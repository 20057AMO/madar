/**
 * docker-manager.ts
 * Madar — Docker orchestration layer.
 * Creates, starts, stops, and inspects per-project containers via Dockerode.
 * Each project gets its own container on its own port(s); the workspace dir
 * lives under WORKSPACES_ROOT and is bind-mounted at /workspace.
 */

import Docker from 'dockerode';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execSync, spawn, execFileSync } from 'child_process';
import {
  loadMeta,
  loadMetaStrict,
  updateMeta,
  updateMetaAsync,
  deleteMeta,
  listMetaSlugs,
  markRequestedStop,
  clearCrashState,
  type CrashInfo,
  type ProjectMeta,
} from './projects-meta';
import { recordActivity, loadActivity, type ActivityEntry } from './project-activity';
import { loadNotes, saveNotes } from './project-notes';
import { loadCanvas, saveCanvas } from './project-canvas';
import { purgeOpencodeProjectRows } from './opencode-store';
import { getWorkspaceMount, mountRefusalCode } from './workspaces-mount';
import { dispatchWebhook } from './webhook-sender';
import { parseCpu, parseMemory, sanitizeLimitsPatch, limitsEqual, isEmptyLimits, checkCeilings, checkCeilingsSync, resolveDefaultLimits, getHostInfo, formatMemory, formatCpu, type ProjectLimits } from './project-limits';
import { runSweep } from './workspace-janitor';
import { WORKSPACE_LIFECYCLE_LOCK } from './janitor-core';
import { isPortConflictError, PORTS_IN_USE_MESSAGE } from './port-conflict-core';
import { HOST_PORT_MANAGER_PORT, resolveDashboardHostPort } from './server-port-core';
import { withFileLockAsync } from './write-queue';
import {
  createOpencodeSession,
  ensureOpencodeSession as ensureOpencodeSessionApi,
  unregisterOpencodeProjectSessions,
} from './opencode-api';
import { ensureServeRunning, probeServe } from './project-serve';
import { publicProject, publicProjects } from './project-public';
import { resolveContainedPath } from './workspace-paths-core';
import { commandEnvironment, gitArgs, isAllowedGitRemote } from './project-git';
import { getGitCredentialForRemote } from './git-credentials';
import {
  WORKSPACE_MARKER_PATH,
  parseWorkspaceMarker,
  safeDockerDaemonVersion,
  type DockerDaemonVersion,
  type WorkspaceToolchainMarker,
} from './workspace-image-core';

// Re-exported so the rest of the app can import these helpers from the
// docker-manager barrel as before.
export { publicProject, publicProjects };
import { deriveServeState, type ServeState } from './serve-core';
import { invalidateProjectsCache } from './projects-cache';
import { ensureProjectChannel, deleteChannel } from './chat-team-store';

const docker = new Docker(); // uses /var/run/docker.sock by default

// Host path where project workspaces live (bind-mounted into containers)
const WORKSPACES_ROOT = process.env.WSD_PROJECTS_DIR || '/workspaces';
// The HOST-side path of the same directory is deliberately NOT a module-level
// constant: bind sources are resolved by the Docker daemon (the Docker Desktop
// VM), so it must be a real host path, and getWorkspaceMount() resolves + audits
// it on every call (env override, else decoded from mountinfo, never a value
// that can go stale after a folder move). Its verdict — including a refuted
// probe — gates project creation right below.

// Base image used for project workspaces (Ubuntu + dev tooling)
const BASE_IMAGE = process.env.WSD_WORKSPACE_IMAGE || 'wsd/workspace:latest';

export function workspaceImageDigest(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^sha\d+:[a-f0-9]+$/i.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

export function workspaceImageDigestsMatch(listed: unknown, current: unknown): boolean {
  const listedDigest = workspaceImageDigest(listed);
  const currentDigest = workspaceImageDigest(current);
  return Boolean(listedDigest && currentDigest && listedDigest === currentDigest);
}

interface WorkspaceImageInspection {
  imageId: string | null;
  labels: Record<string, string>;
}

const WORKSPACE_IMAGE_CACHE_MS = 30_000;
let workspaceImageCache: { value: WorkspaceImageInspection; at: number } | null = null;
let workspaceImageInflight: Promise<WorkspaceImageInspection> | null = null;
let workspaceImageCacheGeneration = 0;

function appendBounded(target: string, chunk: Buffer, limit: number): string {
  const remaining = limit - target.length;
  if (remaining <= 0) return target;
  return target + chunk.toString('utf8', 0, Math.min(chunk.length, remaining));
}

async function inspectWorkspaceImageUncached(): Promise<WorkspaceImageInspection> {
  try {
    const info = await docker.getImage(BASE_IMAGE).inspect() as {
      Id?: unknown;
      Config?: { Labels?: Record<string, unknown> };
      Labels?: Record<string, unknown>;
    };
    const id = workspaceImageDigest(info?.Id);
    const raw = (info?.Config?.Labels ?? info?.Labels ?? {}) as Record<string, unknown>;
    const labels: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string') labels[key] = value;
    }
    return { imageId: id, labels };
  } catch {
    return { imageId: null, labels: {} };
  }
}

export async function inspectWorkspaceImage(): Promise<WorkspaceImageInspection> {
  const cached = workspaceImageCache;
  if (cached && Date.now() - cached.at < WORKSPACE_IMAGE_CACHE_MS) return cached.value;
  if (workspaceImageInflight) return workspaceImageInflight;
  const generation = workspaceImageCacheGeneration;
  const pending = (async () => {
    const value = await inspectWorkspaceImageUncached();
    if (generation === workspaceImageCacheGeneration) {
      workspaceImageCache = { value, at: Date.now() };
    }
    return value;
  })().finally(() => {
    if (generation === workspaceImageCacheGeneration) {
      workspaceImageInflight = null;
    }
  });
  workspaceImageInflight = pending;
  return pending;
}

export function invalidateWorkspaceImageCache(): void {
  workspaceImageCacheGeneration += 1;
  workspaceImageCache = null;
  workspaceImageInflight = null;
}

export async function getDockerDaemonVersion(): Promise<DockerDaemonVersion | null> {
  try {
    return safeDockerDaemonVersion(await docker.version());
  } catch {
    return null;
  }
}

function runBoundedDocker(argv: string[], timeoutMs: number, maxBytes = 64 * 1024): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('docker', argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(null);
      return;
    }
    let stdout = '';
    let settled = false;
    const timer = setTimeout(() => done(null), timeoutMs);
    function done(value: string | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (value === null) {
        try { child.kill('SIGKILL'); } catch {}
      }
      resolve(value);
    }
    child.stdout?.on('data', (chunk: Buffer) => { stdout = appendBounded(stdout, chunk, maxBytes); });
    child.stderr?.on('data', () => {});
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 ? stdout : null));
  });
}

export async function readWorkspaceMarker(): Promise<WorkspaceToolchainMarker | null> {
  let raw: string | null = null;
  try {
    const containers = await docker.listContainers({ all: false });
    const probe = containers.find((c) => (c.Labels || {})['wsd.managed'] === 'true');
    if (probe) raw = await runBoundedDocker(['exec', probe.Id, 'cat', WORKSPACE_MARKER_PATH], 5_000);
  } catch {
    raw = null;
  }
  if (!raw) {
    raw = await runBoundedDocker([
      'run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--entrypoint', '/bin/cat',
      BASE_IMAGE, WORKSPACE_MARKER_PATH,
    ], 15_000);
  }
  return raw ? parseWorkspaceMarker(raw) : null;
}

export async function listWorkspaceImageProjects(currentImageId: string | null): Promise<Array<{
  slug: string;
  containerId: string | null;
  imageId: string | null;
  imageCurrent: boolean;
  running: boolean;
}>> {
  const projects = await listProjects();
  return projects.map((project) => ({
    slug: project.slug,
    containerId: project.containerId ?? null,
    imageId: project.imageId ?? null,
    imageCurrent: Boolean(currentImageId && project.imageId === currentImageId),
    running: project.status === 'running',
  }));
}

export interface ProjectSpec {
  limits?: { cpu?: string | null; memory?: string | null };

  name: string;
  slug: string;
  description?: string;
  image?: string;
  ports?: number[]; // host ports to expose
  env?: Record<string, string>;
}

/**
 * Minimal activity tail carried on the UNAUTHENTICATED project list — the
 * newest event's `{action, at}` ONLY (no id / userId / actorName / details).
 * Keeps `lastTouched` consumers working without disclosing who did what.
 */
export interface ActivityTailEntry {
  action: string;
  at: string;
}

export interface ProjectInfo {
  limits?: ProjectLimits;
  liveLimits?: ProjectLimits;

  id: string;
  name: string;
  slug: string;
  description?: string;
  status: 'running' | 'stopped' | 'created' | 'missing';
  containerId?: string;
  hostPorts?: Record<string, string>;
  createdAt?: string;
  image?: string;
  imageId?: string | null;
  imageCurrent?: boolean;
  ports?: number[];
  env?: Record<string, string>;
  /** Full feed on project detail (viewer+); tail-only {action,at} on the
   *  unauthenticated LIST payload so actor identities/details never leak to
   *  non-members who can read the list but are 403'd on /activity. */
  activity?: (ActivityEntry | ActivityTailEntry)[];
  ownerId?: string;
  members?: { userId: string; role: 'admin' | 'editor' | 'viewer'; addedAt: string }[];
  /** User-defined labels for organizing/filtering projects. */
  tags?: string[];
  /** Last detected crash — set by the crash detector, cleared by start/recreate. */
  crash?: CrashInfo;
  /** Static-site serve state (config + live probe result). */
  serve?: ServeState;
}

// Slug folding/validation lives in the import-free project-slug-core module so
// the auth middleware can reuse it without dragging dockerode + the whole
// service graph into the request hot path (and risking an import cycle).
// Re-exported here for backward compatibility with the existing barrel import.
import { HttpError, canonicalProjectSlug, validateProjectSlug } from './project-slug-core';
export { HttpError, canonicalProjectSlug };

function sanitizeSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || `project-${Date.now()}`;
}

function validateProjectSpec(spec: ProjectSpec): { name: string; slug: string; description?: string; image?: string; ports?: number[]; env: Record<string, string> } {
  const name = String(spec.name ?? '').trim();
  if (!name) throw new HttpError(400, 'Project name is required');

  const slugInput = spec.slug ? String(spec.slug).trim() : sanitizeSlug(name);
  const slug = validateProjectSlug(slugInput);

  const cleanPorts = validatePortSet(spec.ports);

  return {
    name,
    slug,
    description: spec.description ? String(spec.description).trim() : undefined,
    image: spec.image ? String(spec.image).trim() : undefined,
    ports: cleanPorts,
    env: normalizeEnv(spec.env),
  };
}

function normalizeEnv(env?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!env || typeof env !== 'object') return out;
  for (const [k, v] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    if (typeof v === 'string' && v.length <= 4000) out[k] = v;
  }
  return out;
}

/**
 * Host ports Madar itself owns and a project may never claim — THE canonical
 * list (validatePortSet rejects them, currentUsedPorts pre-seeds them, and the
 * duplicate route filters on them; one definition, so the three can never drift
 * the way an inline copy does).
 *
 *  - WSD_PORT — the host-published authenticated dashboard surface. The app
 *    itself keeps listening on PORT inside the container.
 *  - WSD_IDE_PORT / WSD_OPENCODE_PORT — the embedded upstreams' own ports. They
 *    are loopback-bound in-container and NOT published any more, but they are
 *    still the addresses code-server/opencode listen on inside the app container,
 *    so a project holding them can collide with a future publish.
 *  - WSD_EMBED_PROXY_PORT — the ONLY published route to those two surfaces; a
 *    project on this port would simply fail to bind (and would put an
 *    unauthenticated-looking listener where the session gate belongs).
 */
export function reservedMadarPorts(): { port: number; label: string }[] {
  return [
    { port: resolveDashboardHostPort(process.env.WSD_PORT), label: 'the Madar dashboard' },
    { port: Number(process.env.WSD_IDE_PORT) || 8100, label: 'the Madar VS Code service' },
    { port: Number(process.env.WSD_OPENCODE_PORT) || 4096, label: 'the Madar opencode web UI' },
    { port: Number(process.env.WSD_EMBED_PROXY_PORT) || 4097, label: 'the Madar embedded-surface proxy' },
    { port: HOST_PORT_MANAGER_PORT, label: 'the Madar host port manager' },
  ];
}

/**
 * Validate + dedupe a raw port array using the exact rules as project
 * creation: integers 1-65535, no privileged system ports (<1024), no Madar
 * reserved service ports. Sharing this with the create path keeps edit,
 * duplicate and import on one contract. When `max` is given, exceeding it
 * rejects the whole set (create stays uncapped).
 */
export function validatePortSet(ports: unknown, opts?: { max?: number }): number[] {
  const rawPorts = Array.isArray(ports) ? [...ports] : [];
  const seen = new Set<number>();
  const cleanPorts: number[] = [];
  const reserved = reservedMadarPorts();

  for (const raw of rawPorts) {
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new HttpError(400, `Invalid port: ${raw} (must be 1-65535)`);
    }
    if (port < 1024) {
      throw new HttpError(400, `Port ${port} is a privileged system port (1-1023) and cannot be used.`);
    }
    const clash = reserved.find((r) => r.port === port);
    if (clash) {
      throw new HttpError(400, `Port ${port} is reserved for ${clash.label}.`);
    }

    if (seen.has(port)) continue;
    seen.add(port);
    cleanPorts.push(port);
    if (opts?.max && cleanPorts.length > opts.max) {
      throw new HttpError(400, `Too many ports (max ${opts.max})`);
    }
  }

  return cleanPorts;
}

/** All host ports currently claimed: reserved system ports, every project's
 *  declared meta ports, AND their container bindings — including STALE
 *  bindings of edited-but-not-recreated projects and fully stopped containers.
 *  Those bindings live in HostConfig.PortBindings (persist across stop/start),
 *  which the cheap docker list call does not expose, so stopped containers are
 *  inspected individually. Claiming such a port would destroy or brick a
 *  sibling container the moment it starts/recreates.
 */
export async function currentUsedPorts(): Promise<Set<number>> {
  const used = new Set<number>();
  const reserved = reservedMadarPorts().map((r) => r.port);
  for (const p of reserved) used.add(p);
  for (const proj of await listProjects()) {
    for (const p of proj.ports || []) used.add(p);
    let live: number[] = [];
    if (proj.status === 'running') {
      live = Object.values(proj.hostPorts || {}).map(Number);
    } else {
      const info = await getProject(proj.slug);
      live = Object.values(info?.hostPorts || {}).map(Number);
    }
    for (const p of live) {
      if (Number.isInteger(p) && p >= 1024 && p <= 65535) used.add(p);
    }
  }
  return used;
}

/** Reuse requested ports when free; otherwise hand out fresh free ports. */
export function resolvePorts(requested: number[] | undefined, used: Set<number>): number[] {
  const out: number[] = [];
  let probe = 8000;
  for (const raw of Array.isArray(requested) ? requested : []) {
    const p = Number(raw);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) continue;
    if (!used.has(p)) {
      used.add(p);
      out.push(p);
    } else {
      while (used.has(probe)) probe++;
      used.add(probe);
      out.push(probe);
    }
  }
  return out;
}

/** Throw a 404 if no container exists for this slug. */
async function requireContainer(slug: string) {
  const projectSlug = validateProjectSlug(slug);
  const info = await getProject(projectSlug);
  if (!info) throw new HttpError(404, `Project '${projectSlug}' not found`);
  return info;
}

function ensureWorkspaceDir(slug: string): { created: boolean } {
  const dir = path.join(WORKSPACES_ROOT, slug);
  const created = !fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true });
  return { created };
}

// opencode runtime integration (sessions, version, updates) lives in
// services/opencode-api.ts — this module only forwards to it.

/**
 * Register a freshly created workspace with opencode and WAIT for the outcome.
 *
 * This used to be fire-and-forget, which let a 3s client-side abort masquerade
 * as "no session was created" while opencode went on creating it — the caller
 * and opencode then disagreed about the project indefinitely, and nothing
 * detected it. Awaiting a bounded call is cheap on a healthy opencode (it
 * answers in milliseconds, next to the image pull and container start this
 * path already does), never throws when opencode is offline, and hands the
 * unconfirmed case to opencode-api's reconciler so the state converges rather
 * than lies.
 */
async function registerOpencodeProject(slug: string): Promise<void> {
  await createOpencodeSession(slug).catch((e) =>
    console.warn(`[opencode] could not register '${slug}':`, e?.message || e),
  );
}

/** Ensure a project has at least one opencode session (no duplicates). */
export function ensureOpencodeSession(slug: string): void {
  ensureOpencodeSessionApi(slug);
}

/**
 * Best-effort cleanup of opencode sessions bound to a deleted project's
 * directory, so stale sessions don't linger in the web UI. Non-fatal: any
 * failure (opencode down, API shape drift) is silently ignored.
 */
function unregisterOpencodeProject(slug: string): void {
  unregisterOpencodeProjectSessions(slug);
}

/**
 * Make sure the project image exists locally; if not, pull it so
 * `docker create` never fails on a missing image (fresh hosts, CI, etc).
 */
async function ensureImage(image: string): Promise<void> {
  try {
    await docker.getImage(image).inspect();
    return;
  } catch {
    // image not present locally — pull it
  }
  await new Promise<void>((resolve, reject) => {
    docker.pull(image, (err: any, stream: any) => {
      if (err || !stream) {
        return reject(new Error(`Failed to pull ${image}: ${err?.message || 'no stream'}`));
      }
      stream.on('data', () => { /* progress */ });
      stream.on('end', () => resolve());
      stream.on('close', () => resolve());
      stream.on('error', (e: Error) => reject(new Error(`Failed to pull ${image}: ${e.message}`)));
    });
  });
}

const PROJECT_PIDS_LIMIT_DEFAULT = 512;
const PROJECT_PIDS_LIMIT_MIN = 64;
const PROJECT_PIDS_LIMIT_MAX = 4096;

export function resolveProjectPidsLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return PROJECT_PIDS_LIMIT_DEFAULT;
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(value) || value < PROJECT_PIDS_LIMIT_MIN || value > PROJECT_PIDS_LIMIT_MAX) {
    console.warn('[security] invalid WSD_PROJECT_PIDS_LIMIT, using default', PROJECT_PIDS_LIMIT_DEFAULT);
    return PROJECT_PIDS_LIMIT_DEFAULT;
  }
  return value;
}

export function buildProjectHostConfig(opts: {
  bindSource: string;
  portBindings: Record<string, unknown>;
  limits?: ProjectLimits;
}) {
  return {
    Binds: [`${opts.bindSource}:/workspace`],
    PortBindings: opts.portBindings,
    Privileged: false,
    SecurityOpt: ['no-new-privileges:true'],
    PidsLimit: resolveProjectPidsLimit(process.env.WSD_PROJECT_PIDS_LIMIT),
    // Resource limits – omitted if undefined (unlimited).
    ...(opts.limits?.memory ? { Memory: parseMemory(opts.limits.memory)!.bytes } : {}),
    ...(opts.limits?.cpu ? { NanoCpus: parseCpu(opts.limits.cpu)!.nano } : {}),
    // Without MemorySwap Docker silently defaults swap to 2× RAM, which
    // would undermine the memory cap. MemorySwap is the memory+swap TOTAL,
    // so passing the exact memory limit disables swap: the container is
    // OOM-killed at the cap instead of thrashing host swap. NB -1 would mean
    // UNLIMITED swap — that is the opposite of what a "limit" promises.
    ...(opts.limits?.memory
      ? { MemorySwap: parseMemory(opts.limits.memory)!.bytes }
      : {}),
    RestartPolicy: { Name: 'unless-stopped' },
  };
}

/**
 * Create a project: provision workspace dir + launch container.
 */
export async function createProject(spec: ProjectSpec, userId?: string): Promise<ProjectInfo> {
  const clean = validateProjectSpec(spec);
  // Compute effective limits: request > previous meta > defaults (if any).
  const rawLimits = spec.limits || {};
  let effectiveLimits: ProjectLimits | undefined;
  const prevMeta = loadMeta(clean.slug);
  if (rawLimits.cpu !== undefined || rawLimits.memory !== undefined) {
    // User explicitly provided a limits patch.
    let merged: ProjectLimits;
    try {
      merged = sanitizeLimitsPatch(rawLimits, {});
      await checkCeilings(merged, await getHostInfo());
    } catch (e: any) {
      throw new HttpError(400, e?.message || 'Invalid resource limits');
    }
    effectiveLimits = isEmptyLimits(merged) ? undefined : merged;
  } else if (prevMeta?.limits) {
    // Re-derived from stored meta — re-validate against the CURRENT host so a
    // migrated/down-sized host can never silently oversubscribe. A stored set
    // that no longer fits degrades to unlimited (logged), not a hard 400.
    try {
      const merged = sanitizeLimitsPatch(prevMeta.limits, {});
      await checkCeilings(merged, await getHostInfo());
      effectiveLimits = isEmptyLimits(merged) ? undefined : merged;
    } catch (e: any) {
      console.warn(`[limits] stored limits for '${clean.slug}' no longer fit this host, ignoring`, e?.message);
      effectiveLimits = undefined;
    }
  } else {
    // New project – apply defaults from env if defined. A misconfigured
    // WSD_DEFAULT_* must never 500 every create: warn and run unlimited.
    try {
      effectiveLimits = await resolveDefaultLimits();
    } catch (e: any) {
      console.warn('[limits] invalid WSD_DEFAULT_CPU/WSD_DEFAULT_MEMORY, ignoring defaults', e?.message);
      effectiveLimits = undefined;
    }
  }

  const existing = await getProject(clean.slug);
  if (existing) {
    throw new HttpError(409, `Project '${clean.slug}' already exists`);
  }

  const slug = clean.slug;
  // Guard against silently inheriting files left behind by a previously
  // deleted project (crash mid-delete, pre-upgrade leftovers, manual dirs).
  // The janitor archives such strays automatically, so this window is small.
  const workDirPath = path.join(WORKSPACES_ROOT, slug);
  if (!loadMeta(slug) && fs.existsSync(workDirPath)) {
    let hasLeftovers = false;
    try {
      hasLeftovers = fs
        .readdirSync(workDirPath)
        .some((f) => f !== '.archive' && !f.startsWith('.'));
    } catch {
      /* unreadable — let creation proceed */
    }
    if (hasLeftovers) {
      throw new HttpError(
        409,
        `A workspace folder '${slug}' already exists from an earlier project. ` +
          'It is archived automatically within a few minutes — retry shortly.',
      );
    }
  }
  // A wrong-or-stale bind source is a silent-wrong-mount trap: dockerode hands
  // the string to the daemon, which resolves it on the daemon host (Docker
  // Desktop VM), not inside this container — and a stale-but-existing path
  // mounts happily, so every project file lands where nobody can see it. Three
  // DISTINCT refusals, each naming its real cause. Checked BEFORE touching the
  // mount, so a broken one reports its own cause instead of a raw ENOENT.
  const mount = getWorkspaceMount();
  const refusal = mountRefusalCode(mount);
  const hostPath = mount.hostPath;
  if (refusal === 'unresolvable' || !hostPath) {
    throw new HttpError(
      500,
      'The host path of the workspaces directory could not be determined — ' +
        'project containers would mount the wrong directory. ' +
        mount.hint,
    );
  }
  if (refusal === 'broken') {
    throw new HttpError(
      500,
      `The workspaces bind mount is broken (${mount.state}) — project containers ` +
        'would mount a directory nobody can see, so creation is refused. ' +
        mount.hint,
    );
  }
  if (refusal === 'refuted') {
    // Positive knowledge of breakage: a probe container looked at the decoded
    // host path and did not see the canary this app wrote, so the daemon mounts a
    // different directory than the one we audited. The message deliberately
    // omits the decoded path (creators are not necessarily admins).
    throw new HttpError(
      500,
      'The decoded workspaces host path was REFUTED by the probe container — ' +
        'project containers would mount a different directory than the one this ' +
        'app writes to, so creation is refused. Fix the bind mount (or set ' +
        'WSD_WORKSPACES_HOST_DIR in .env to the absolute host path of ./workspaces) ' +
        'and retry.',
    );
  }
  const bindSource = `${hostPath.replace(/\\/g, '/')}/${slug}`;
  const containerName = `wsd-${slug}`;
  const image = clean.image || BASE_IMAGE;
  await ensureImage(image);
  const workspaceImage = await inspectWorkspaceImage();

  // Port mappings: expose requested host ports (bound to all interfaces)
  const portBindings: Record<string, any> = {};
  const exposedPorts: Record<string, any> = {};
  const hostPorts: Record<string, string> = {};
  if (clean.ports) {
    for (const p of clean.ports) {
      const key = `${p}/tcp`;
      exposedPorts[key] = {};
      portBindings[key] = [{ HostIp: '0.0.0.0', HostPort: String(p) }];
      hostPorts[String(p)] = String(p);
    }
  }

  const committed = await withFileLockAsync(WORKSPACE_LIFECYCLE_LOCK, async () => {
    const { created } = ensureWorkspaceDir(slug);
    let containerId: string | undefined;
    try {
      const container = await docker.createContainer({
        name: containerName,
        Image: image,
        Cmd: ['/bin/bash', '-c', 'sleep infinity'],
        Tty: true,
        OpenStdin: true,
        Env: [
          ...Object.entries(clean.env || {}).map(([k, v]) => `${k}=${v}`),
          'DEBIAN_FRONTEND=noninteractive',
        ],
        ExposedPorts: exposedPorts,
        HostConfig: buildProjectHostConfig({
          bindSource,
          portBindings,
          limits: effectiveLimits,
        }),
        Labels: {
          'wsd.project': slug,
          'wsd.name': clean.name,
          'wsd.managed': 'true',
          'wsd.createdAt': new Date().toISOString(),
        },
        WorkingDir: '/workspace',
      });
      containerId = container.id;
      try {
        await container.start();
      } catch (err: any) {
        if (isPortConflictError(err?.message)) {
          throw new HttpError(409, PORTS_IN_USE_MESSAGE);
        }
        throw err;
      }
      const createdAt = new Date().toISOString();
      // The read-modify-write below runs INSIDE the per-slug meta queue
      // (updateMetaAsync), which is the whole point: the previous loadMeta/saveMeta
      // pair was unlocked, so a writer that held a document across an await (the
      // shape updateProjectLimits uses) could interleave here and persist its STALE
      // copy — silently reverting this fresh container's createdAt / ports / image.
      // Queued, each writer loads the other's result and only its own fields change.
      await updateMetaAsync(slug, (meta) => {
        // Merge with any existing meta instead of overwriting: a recreate (or any
        // later call with the same slug) must preserve membership, owner and the
        // snapshot schedule rather than silently demoting a team project to the
        // "legacy, allow all" state. A fresh slug sees an empty meta → current behavior.
        // Crash state (crash / requestedStop / crashWatch) is NEVER carried over —
        // a brand-new container starts clean; the detector re-seeds its watch on
        // the next inspect pass.
        Object.assign(meta, {
          name: clean.name,
          description: clean.description,
          image,
          ports: clean.ports,
          limits: effectiveLimits,
          createdAt,
          env: clean.env,
        });
        // Activity history is owned by project-activity (activity.json) — never
        // carried through meta, even on a recreate where the document may hold
        // legacy rows. Force the store's lazy backfill HERE, while meta.json on disk
        // still holds the legacy `activity` array: the deletes below then wipe
        // meta.activity, and a deferred migration would read the already-cleaned
        // meta → [] (the pre-migration history would be lost on the first recreate).
        loadActivity(slug);
        delete meta.activity;
        delete meta.crash;
        delete meta.requestedStop;
        delete meta.crashWatch;
      });
      return { containerId, createdAt };
    } catch (err) {
      if (containerId) {
        await docker.getContainer(containerId).remove({ force: true }).catch((e: any) =>
          console.warn(`[create] rollback failed to remove container '${slug}':`, e?.message || e),
        );
      }
      if (created) removeWorkspaceDir(slug);
      throw err;
    }
  });

  await registerOpencodeProject(slug);

  const info: ProjectInfo = {
    id: committed.containerId,
    name: clean.name,
    slug,
    description: clean.description,
    status: 'running',
    containerId: committed.containerId,
    hostPorts,
    createdAt: committed.createdAt,
    image,
    imageId: image === BASE_IMAGE ? workspaceImage.imageId : null,
    imageCurrent: image === BASE_IMAGE && Boolean(workspaceImage.imageId),
    ports: clean.ports,
    env: clean.env,
    limits: effectiveLimits,
    liveLimits: effectiveLimits,
  };
  // The `created` event lands in the activity store (append oldest→newest).
  recordActivity(slug, 'created', { userId });

  // A project gets its own auto channel (project:<slug>) tied to its lifecycle —
  // created here (create covers fresh + recreate + duplicate) so the team can
  // discuss the project from the moment it exists. Never breaks creation.
  try {
    await ensureProjectChannel(slug, clean.name, userId);
  } catch (e: any) {
    console.warn(`[chat] could not create auto channel for '${slug}':`, e?.message || e);
  }

  // If the persisted meta enables static-site serving, (re)start the serve
  // process now that the fresh container is up. Never throws — a failed serve
  // must not break creation. createProject also serves as the recreate path
  // (recreateProject routes through it) with the prev-meta merge preserving
  // `serve`, so a recreate transparently re-runs the server.
  await ensureServeRunning(slug).catch((e) =>
    console.warn(`[serve] could not start for '${slug}' during create:`, e?.message || e)
  );

  // Event-driven janitor pass: any orphan that accumulated while the app was
  // running is archived immediately, so code-server's explorer (rooted at
  // /workspaces) shows exactly the Projects-page set right now — not at the
  // next periodic sweep. Meta exists by this point, so the new project is
  // already "live" from the sweep's perspective.
  void runSweep().catch((e) =>
    console.warn(`[janitor] create sweep failed for '${slug}':`, e?.message || e),
  );

  dispatchWebhook('created', { event: 'created', slug, name: clean.name, at: new Date().toISOString() });

  // A new container is immediately listable — drop any cached project list.
  invalidateProjectsCache();

  return info;
}

/**
 * List all WSD-managed projects (containers with wsd.managed=true).
 */
export async function listProjects(): Promise<ProjectInfo[]> {
  const [containers, workspaceImage] = await Promise.all([
    docker.listContainers({ all: true }),
    inspectWorkspaceImage(),
  ]);
  const projects: ProjectInfo[] = [];

  for (const c of containers) {
    const labels = c.Labels || {};
    if (labels['wsd.managed'] !== 'true') continue;

    const slug = labels['wsd.project'] || c.Names[0]?.replace(/^\//, '');
    const ports: Record<string, string> = {};
    for (const p of c.Ports || []) {
      if (p.PublicPort) ports[String(p.PrivatePort)] = String(p.PublicPort);
    }
    const listedImageId = workspaceImageDigest(c.ImageID);

    const project: ProjectInfo = {
      id: c.Id,
      name: labels['wsd.name'] || slug.replace(/^wsd-/, ''),
      slug,
      status: c.State === 'running' ? 'running' : 'stopped',
      containerId: c.Id,
      hostPorts: ports,
      createdAt: labels['wsd.createdAt'],
      imageId: listedImageId,
      imageCurrent: workspaceImageDigestsMatch(c.ImageID, workspaceImage.imageId),
    };

    const meta = loadMeta(slug);
    if (meta) {
      if (meta.name) project.name = meta.name;
      project.description = meta.description;
      project.image = meta.image;
      project.ports = meta.ports;
      project.limits = meta.limits;
      project.env = meta.env;
      // Tail-only on the list: the newest event as {action,at} — full actor
      // identities/details stay on the viewer-gated detail/activity routes,
      // because /api/projects is readable by ANY authenticated user.
      project.activity = loadActivity(slug).slice(-1).map(({ action, at }) => ({ action, at }));
      project.ownerId = meta.ownerId;
      project.members = meta.members;
      project.tags = meta.tags;
      project.crash = meta.crash;
      // Config-only serve state on the list (no per-project HTTP probe — that
      // would be N+1 invocations across every project on every list call).
      project.serve = deriveServeState(meta.serve, meta.ports, null);
    }

    projects.push(project);
  }

  return projects;
}

/**
 * Get a single project by slug — O(1) direct container lookup.
 */
export async function getProject(slug: string): Promise<ProjectInfo | null> {
  try {
    const projectSlug = validateProjectSlug(slug);
    const container = docker.getContainer(`wsd-${projectSlug}`);
    const [data, workspaceImage] = await Promise.all([
      container.inspect(),
      inspectWorkspaceImage(),
    ]);

    const labels = data.Config?.Labels || {};
    if (labels['wsd.managed'] !== 'true') return null;

    const ports: Record<string, string> = {};
    const portBindings = (data.HostConfig?.PortBindings || {}) as Record<string, Array<{ HostPort?: string }>>;
    for (const [priv, bindings] of Object.entries(portBindings)) {
      if (bindings && bindings.length > 0 && bindings[0].HostPort) {
        ports[priv.replace('/tcp', '')] = bindings[0].HostPort;
      }
    }
    const inspectedImageId = workspaceImageDigest(data.Image);

    const project: ProjectInfo = {
      id: data.Id?.slice(0, 12) || '',
      name: labels['wsd.name'] || projectSlug,
      slug: projectSlug,
      status: data.State?.Running ? 'running' : 'stopped',
      containerId: data.Id || '',
      hostPorts: ports,
      createdAt: labels['wsd.createdAt'],
      imageId: inspectedImageId,
      imageCurrent: workspaceImageDigestsMatch(data.Image, workspaceImage.imageId),
    };

    const meta = loadMeta(projectSlug);
    if (meta) {
      if (meta.name) project.name = meta.name;
      project.description = meta.description;
      project.image = meta.image;
      project.ports = meta.ports;
      project.limits = meta.limits;
      project.env = meta.env;
      project.activity = loadActivity(projectSlug);
      project.ownerId = meta.ownerId;
      project.members = meta.members;
      project.tags = meta.tags;
      project.crash = meta.crash;
    }

    // Derive live limits from HostConfig (Memory / NanoCpus are set only
    // when a limit was applied at container creation; Docker reports 0 when
    // unlimited).
    const liveLimits: ProjectLimits = {};
    if (typeof data.HostConfig?.Memory === 'number' && data.HostConfig.Memory > 0) {
      liveLimits.memory = formatMemory(data.HostConfig.Memory);
    }
    if (typeof data.HostConfig?.NanoCpus === 'number' && data.HostConfig.NanoCpus > 0) {
      liveLimits.cpu = formatCpu(data.HostConfig.NanoCpus);
    }
    project.liveLimits = Object.keys(liveLimits).length ? liveLimits : undefined;

    // Serve state on single-project detail: probe the live HTTP endpoint when
    // the config enables serve AND the container is running, so the UI gets an
    // honest `active` (the cheap list path is config-only).
    const serveMeta = meta?.serve;
    if (serveMeta) {
      const running = Boolean(data.State?.Running);
      if (serveMeta.enabled && running) {
        const hostPort =
          serveMeta.port !== undefined && meta?.ports?.includes(serveMeta.port)
            ? serveMeta.port
            : meta?.ports?.[0];
        const probe =
          hostPort !== undefined ? await probeServe(projectSlug, hostPort) : null;
        project.serve = deriveServeState(serveMeta, meta?.ports, probe);
      } else {
        project.serve = deriveServeState(serveMeta, meta?.ports, null);
      }
    }

    return project;
  } catch {
    return null;
  }
}

/**
 * Start a stopped project container.
 */
export async function startProject(slug: string, userId?: string): Promise<ProjectInfo> {
  const projectSlug = validateProjectSlug(slug);
  await requireContainer(projectSlug);
  const container = docker.getContainer(`wsd-${projectSlug}`);
  await container.start();
  // An explicit start clears any prior crash and the requestedStop marker the
  // detector uses to tell intentional stops apart from crashes.
  clearCrashState(projectSlug);
  recordActivity(projectSlug, 'started', { userId });
  // Re-run the static-site serve process now that the container is back up.
  // Never throws — a failed serve must not break the start.
  await ensureServeRunning(projectSlug).catch((e) =>
    console.warn(`[serve] could not start for '${projectSlug}' during start:`, e?.message || e)
  );
  const info = await getProject(projectSlug);
  if (!info) throw new HttpError(500, 'Project not found after start');
  info.status = 'running';
  dispatchWebhook('started', {
    event: 'started',
    slug: projectSlug,
    name: loadMeta(projectSlug)?.name || projectSlug,
    at: new Date().toISOString(),
  });
  // Status changed — force the next project-list read to rebuild.
  invalidateProjectsCache();
  return info;
}

/**
 * Stop a running project container.
 */
export async function stopProject(slug: string, userId?: string): Promise<ProjectInfo> {
  const projectSlug = validateProjectSlug(slug);
  await requireContainer(projectSlug);
  // Mark the stop as INTENTIONAL *before* the container exits, so a crash
  // sweep racing the stop can never classify this graceful shutdown as a
  // crash (both are synchronous on the event loop, but the sweep may already
  // hold an inspect promise).
  markRequestedStop(projectSlug);
  const container = docker.getContainer(`wsd-${projectSlug}`);
  await container.stop();
  recordActivity(projectSlug, 'stopped', { userId });
  const info = await getProject(projectSlug);
  if (!info) throw new HttpError(500, 'Project not found after stop');
  info.status = 'stopped';
  dispatchWebhook('stopped', {
    event: 'stopped',
    slug: projectSlug,
    name: loadMeta(projectSlug)?.name || projectSlug,
    at: new Date().toISOString(),
  });
  // Status changed — force the next project-list read to rebuild.
  invalidateProjectsCache();
  return info;
}

/**
 * Remove a project entirely: container, meta store AND its workspace files
 * from disk. opencode session cleanup is best-effort (non-fatal).
 */
export async function removeProject(slug: string, userId?: string): Promise<void> {
  const projectSlug = validateProjectSlug(slug);
  await requireContainer(projectSlug);
  const removedMeta = loadMeta(projectSlug);
  const container = docker.getContainer(`wsd-${projectSlug}`);
  await container.remove({ force: true });
  // Record `deleted` BEFORE the meta store (and activity.json) are wiped —
  // the entry must exist while the project still does.
  recordActivity(projectSlug, 'deleted', { userId });
  deleteMeta(projectSlug);
  removeWorkspaceDir(projectSlug);
  unregisterOpencodeProject(projectSlug);
  purgeOpencodeProjectRows([projectSlug]);
  // The project's auto channel dies with it (messages + uploads reclaimed).
  try {
    await deleteChannel(`project:${projectSlug}`);
  } catch (e: any) {
    console.warn(`[chat] could not delete auto channel for '${projectSlug}':`, e?.message || e);
  }
  dispatchWebhook('deleted', {
    event: 'deleted',
    slug: projectSlug,
    name: removedMeta?.name || projectSlug,
    at: new Date().toISOString(),
  });
  // If the workspace dir could not be fully removed (busy files, partial
  // failure), archive the leftover NOW instead of letting it haunt
  // code-server/opencode until the next periodic sweep.
  void runSweep().catch((e) =>
    console.warn(`[janitor] remove sweep failed for '${projectSlug}':`, e?.message || e),
  );
  // The project no longer exists — drop any cached project list.
  invalidateProjectsCache();
}

/**
 * Delete a workspace directory from disk — path-escape guarded, and failures
 * are non-fatal (the janitor archives any leftover on its next sweep).
 */
function removeWorkspaceDir(slug: string): void {
  try {
    const root = path.resolve(WORKSPACES_ROOT);
    const dir = path.resolve(root, slug);
    if (dir !== root && !dir.startsWith(root + path.sep)) return;
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* janitor archives leftovers */
  }
}

/**
 * Get a project container's logs.
 */
export async function projectLogs(slug: string, tail = 200): Promise<string> {
  const projectSlug = validateProjectSlug(slug);
  await requireContainer(projectSlug);
  const container = docker.getContainer(`wsd-${projectSlug}`);
  const logs = await container.logs({ stdout: true, stderr: true, tail });
  return logs.toString('utf8');
}

export { WORKSPACES_ROOT, BASE_IMAGE };

// ── Extended project capabilities ────────────────────────────

export interface ProjectStats {
  running: boolean;
  cpuPct: number;
  memBytes: number;
  memLimit: number;
  memPct: number;
  startedAt: string | null;
}

/** One-shot container stats (CPU %, memory) + uptime from inspect. */
export async function getProjectStats(slug: string): Promise<ProjectStats> {
  const projectSlug = validateProjectSlug(slug);
  await requireContainer(projectSlug);
  const container = docker.getContainer(`wsd-${projectSlug}`);
  const [stats, inspect] = await Promise.all([
    container.stats({ stream: false }) as unknown as any,
    container.inspect(),
  ]);

  const cpuDelta =
    (stats.cpu_stats?.cpu_usage?.total_usage || 0) -
    (stats.precpu_stats?.cpu_usage?.total_usage || 0);
  const sysDelta =
    (stats.cpu_stats?.system_cpu_usage || 0) -
    (stats.precpu_stats?.system_cpu_usage || 0);
  const cpuCount = stats.cpu_stats?.online_cpus || 1;
  const cpuPct = sysDelta > 0 ? (cpuDelta / sysDelta) * cpuCount * 100 : 0;

  const memBytes = stats.memory_stats?.usage || 0;
  const memLimit = stats.memory_stats?.limit || 0;
  const memPct = memLimit > 0 ? (memBytes / memLimit) * 100 : 0;

  return {
    running: Boolean(inspect?.State?.Running),
    cpuPct: Math.round(cpuPct * 10) / 10,
    memBytes,
    memLimit,
    memPct: Math.round(memPct * 10) / 10,
    startedAt: inspect?.State?.StartedAt || null,
  };
}

export interface PortHealth {
  port: string;
  hostPort: string;
  status: 'open' | 'refused' | 'timeout' | 'error';
  httpCode: number | null;
  ms: number;
}

/** Probe each published host port over HTTP from inside the control container. */
export async function checkProjectPorts(slug: string): Promise<PortHealth[]> {
  const project = await requireContainer(slug);
  if (!project.hostPorts || Object.keys(project.hostPorts).length === 0) return [];

  const results: PortHealth[] = [];
  for (const [priv, pub] of Object.entries(project.hostPorts)) {
    const started = Date.now();
    const url = `http://host.docker.internal:${pub}/`;
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(3000),
      });
      results.push({
        port: priv,
        hostPort: pub,
        status: 'open',
        httpCode: res.status,
        ms: Date.now() - started,
      });
    } catch (err: any) {
      results.push({
        port: priv,
        hostPort: pub,
        status: err?.name === 'TimeoutError' ? 'timeout' : 'refused',
        httpCode: null,
        ms: Date.now() - started,
      });
    }
  }
  return results;
}

/** Stop + recreate a project container from its stored meta (env/image/ports). */
export async function recreateProject(slug: string, userId?: string): Promise<ProjectInfo> {
  const projectSlug = validateProjectSlug(slug);
  const proj = await requireContainer(projectSlug);
  // Strict load: a CORRUPT meta store must never be silently rebuilt from
  // defaults here — recreate writes a fresh document over meta.json, and doing
  // so would destroy the only copy of name/description/ports/env/limits.
  const meta: ProjectMeta = loadMetaStrict(projectSlug) ?? { activity: [] };

  if (proj.containerId) {
    const c = docker.getContainer(proj.containerId);
    await c.stop().catch(() => {});
    await c.remove({ force: true }).catch(() => {});
  }

  const created = await createProject({
    name: meta.name || proj.name,
    slug: projectSlug,
    description: meta.description,
    image: meta.image,
    ports: meta.ports,
    env: meta.env,
    limits: meta.limits,
  }, userId);

  // createProject already recorded 'created' + fired the 'created' webhook;
  // the recreate gets its OWN activity entry + webhook on top (a genuine
  // teardown + rebuild worth distinguishing from a fresh create).
  recordActivity(projectSlug, 'recreated', { userId });
  dispatchWebhook('recreated', {
    event: 'recreated',
    slug: projectSlug,
    name: meta.name || proj.name,
    at: new Date().toISOString(),
  });
  // Teardown + rebuild changed status/container — refresh the cached list.
  invalidateProjectsCache();
  return created;
}

export interface UpdatePortsResult {
  project: ProjectInfo;
  needsRecreate: boolean;
}

/**
 * Persist a new published-port set for an existing project. The set is
 * validated, conflict-checked against every other project's claimed ports and
 * Madar's reserved ports (own current set excluded), then written to meta
 * immediately. The live container catches up only on the next explicit
 * "Recreate container" — Docker cannot rebind published ports on a running
 * or stopped container, so `needsRecreate` reports honestly whether the
 * current binding already matches the requested set.
 */
export async function updateProjectPorts(slug: string, requested: number[], userId?: string): Promise<UpdatePortsResult> {
  const projectSlug = validateProjectSlug(slug);
  const proj = await requireContainer(projectSlug);

  const used = await currentUsedPorts();
  for (const p of proj.ports || []) used.delete(p);
  for (const p of Object.values(proj.hostPorts ?? {}).map(Number)) used.delete(p);
  const taken = requested.filter((p) => used.has(p));
  if (taken.length > 0) {
    const err = new HttpError(409, `Ports already in use: ${taken.join(', ')}`);
    (err as any).taken = taken;
    throw err;
  }

  updateMeta(projectSlug, (meta) => {
    meta.ports = requested;
  });
  recordActivity(projectSlug, 'ports_updated', { userId, details: { ports: requested.map(String) } });

  const live = Object.values(proj.hostPorts ?? {})
    .map(Number)
    .sort((a, b) => a - b);
  const want = [...requested].sort((a, b) => a - b);
  const needsRecreate = live.length !== want.length || live.some((p, i) => p !== want[i]);

  return { project: { ...proj, ports: requested }, needsRecreate };
}

export interface UpdateLimitsResult {
  limits: ProjectLimits | undefined;
  needsRecreate: boolean;
}

/**
 * Persist new CPU/memory limits for an existing project. The limits are
 * validated against host capacity, then written to meta immediately. The
 * live container catches up only on the next explicit "Recreate container" —
 * Docker cannot change a running/stopped container's cgroup limits, so
 * `needsRecreate` reports honestly whether the current container already
 * applies the requested set.
 */
export async function updateProjectLimits(slug: string, patch: Partial<ProjectLimits>, userId?: string): Promise<UpdateLimitsResult> {
  const projectSlug = validateProjectSlug(slug);
  const proj = await requireContainer(projectSlug);

  // Resolve host capabilities BEFORE taking the lock, then validate SYNCHRONOUSLY
  // inside it. Holding the meta lock across an await was the lost-update class:
  // a sync writer (ports/tags/notes/crash-state) runs during the await, and the
  // mutator then persisted its pre-await document, silently reverting it. A sync
  // mutator closes that window structurally — a sync caller can never interleave
  // with it (single-threaded), and no other writer can slip in because there is
  // no await between the load and the save. See write-queue.ts.
  const host = await getHostInfo();
  const meta = updateMeta(projectSlug, (m) => {
    let merged: ProjectLimits;
    try {
      merged = sanitizeLimitsPatch(patch, m.limits ?? {});
      checkCeilingsSync(merged, host);
    } catch (e: any) {
      throw new HttpError(400, e?.message || 'Invalid resource limits');
    }
    m.limits = isEmptyLimits(merged) ? undefined : merged;
  });
  recordActivity(projectSlug, 'limits_updated', { userId, details: meta.limits ?? undefined });

  // requireContainer already inspected the container — reuse its liveLimits
  // instead of paying for a second Docker inspect per edit.
  const needsRecreate = !limitsEqual(meta.limits, proj.liveLimits);

  return { limits: meta.limits, needsRecreate };
}

export interface ScriptRunResult {
  exitCode: number | null;
  output: string;
}

/**
 * Shared docker-exec stream collector: demuxes the [stream][pad][len][payload]
 * frames (merging stdout+stderr), caps output, and tears down on timeout.
 */
async function collectExecOutput(
  exec: Docker.Exec,
  opts: { timeoutMs: number; maxOutput: number }
): Promise<ScriptRunResult> {
  const stream: any = await exec.start({ hijack: false });

  let output = '';
  let raw = Buffer.alloc(0);
  await new Promise<void>((resolve) => {
    const onData = (d: Buffer) => {
      // docker stream: [1 byte stream][3 bytes padding][4 byte big-endian len]
      // then payload. Demux by walking frames in case a chunk splits a frame.
      raw = Buffer.concat([raw, d]);
      while (raw.length >= 8) {
        const size = raw.readUInt32BE(4);
        if (raw.length < 8 + size) break;
        output += raw.subarray(8, 8 + size).toString('utf8');
        raw = raw.subarray(8 + size);
      }
      if (output.length > opts.maxOutput) output = output.slice(-opts.maxOutput);
    };
    stream.on('data', onData);
    stream.on('end', resolve);
    stream.on('error', resolve);
    const timer = setTimeout(() => {
      try {
        stream.destroy();
      } catch {
        /* ignore */
      }
      resolve();
    }, opts.timeoutMs);
    stream.on('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  const info = await exec.inspect().catch(() => null);
  return { exitCode: info?.ExitCode ?? null, output };
}

/**
 * Run a shell command INSIDE the project's container (docker exec).
 *
 * This is the sanctioned execution path for AI-agent tool calls: commands run
 * under the container's own filesystem/isolated PID+net namespaces instead of
 * on the backend host. `collectExecOutput` is async and never blocks the
 * event loop (unlike the old host-side execSync).
 */
export async function execInProjectContainer(
  slug: string,
  cmd: string,
  opts: { timeoutMs?: number; maxOutput?: number } = {}
): Promise<ScriptRunResult> {
  const projectSlug = validateProjectSlug(slug);
  const proj = await requireContainer(projectSlug);
  if (proj.status !== 'running') throw new HttpError(409, 'Project is stopped. Start it first.');

  const container = docker.getContainer(`wsd-${projectSlug}`);
  const exec = await container.exec({
    Cmd: ['bash', '-lc', cmd],
    AttachStdout: true,
    AttachStderr: true,
  });
  return collectExecOutput(exec, {
    timeoutMs: opts.timeoutMs ?? 120_000,
    maxOutput: opts.maxOutput ?? 300_000,
  });
}

/** Run `npm run <script>` inside the project container (must be running). */
export async function runProjectScript(slug: string, script: string): Promise<ScriptRunResult> {
  const projectSlug = validateProjectSlug(slug);
  const proj = await requireContainer(projectSlug);
  if (proj.status !== 'running') throw new HttpError(409, 'Project is stopped. Start it first.');

  const container = docker.getContainer(`wsd-${projectSlug}`);
  const exec = await container.exec({
    Cmd: ['sh', '-lc', `npm run ${script} 2>&1`],
    AttachStdout: true,
    AttachStderr: true,
  });
  return collectExecOutput(exec, { timeoutMs: 180_000, maxOutput: 300_000 });
}

type GitCloneError = HttpError & { code: string };

function cloneFailure(statusCode: number, code = 'CLONE_FAILED', message = 'Git clone failed. Check the repository URL and remote access.'): GitCloneError {
  const err = new HttpError(statusCode, message) as HttpError & { code: string };
  err.code = code;
  return err;
}

/** git clone into the project workspace (empty workspace → root, else subdir). */
export async function cloneIntoWorkspace(
  slug: string,
  url: string,
  userId?: string,
  fullHistory = false,
): Promise<{ target: string }> {
  const projectSlug = validateProjectSlug(slug);
  // The base comes from the shared containment primitive, not from
  // `path.resolve(WORKSPACES_ROOT, slug)`. `validateProjectSlug` folds the slug
  // to `[a-z0-9-]`, so this is not reachable as an escape today — but the
  // lexical join made every claim about this function's target depend on a
  // filter in ANOTHER file staying strict, which is exactly the "accident of
  // routing instead of containment" the primitive exists to remove. The
  // primitive also refuses a workspace that is itself a link, which matters
  // below because git writes THROUGH the directory it is handed.
  const base = resolveContainedPath(WORKSPACES_ROOT, projectSlug, '', { mustExist: true });
  if (!fs.existsSync(base)) throw new HttpError(404, `Project workspace '${projectSlug}' not found`);

  const cleanUrl = String(url ?? '').trim();
  if (!isAllowedGitRemote(cleanUrl)) {
    throw new HttpError(400, 'Invalid git repository URL');
  }
  const credential = await getGitCredentialForRemote(userId, cleanUrl);

  const existing = fs.readdirSync(base).filter((f) => f !== '.git');
  const target = existing.length === 0 ? base : path.join(base, repoName(cleanUrl));
  const relTarget = relativeCloneTarget(base, target);
  resolveContainedPath(WORKSPACES_ROOT, projectSlug, relTarget, { mustExist: false });

  // If we're cloning into the root, the only thing there may be the auto-init
  // .git scaffold (no commits) created for opencode registration — drop it so
  // `git clone` can seed the workspace. Keep any .git that has real history.
  if (target === base && fs.existsSync(path.join(base, '.git'))) {
    let hasCommits = true;
    try {
      hasCommits =
        execFileSync('git', ['-C', base, 'rev-parse', '--verify', 'HEAD'], {
          stdio: 'pipe',
        }).toString().trim().length > 0;
    } catch {
      hasCommits = false;
    }
    if (hasCommits) {
      throw cloneFailure(409, 'CLONE_TARGET_EXISTS', 'This project already contains a Git repository. Cloning here would overwrite it.');
    }
    if (!hasCommits) {
      fs.rmSync(path.join(base, '.git'), { recursive: true, force: true });
    }
  }

  // `git clone` creates the destination itself, so a link planted after the
  // containment check above would be followed. Pre-create it with a single
  // non-recursive mkdir — atomic, and it refuses an existing leaf — then
  // re-prove containment through the primitive before handing it to git.
  if (relTarget !== '') {
    try {
      const targetStat = fs.lstatSync(target);
      if (targetStat.isSymbolicLink() || !targetStat.isDirectory() || fs.readdirSync(target).length > 0) {
        throw cloneFailure(409, 'CLONE_TARGET_EXISTS', 'A folder with this repository name already exists and is not empty.');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    try {
      fs.mkdirSync(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw cloneFailure(502);
      resolveContainedPath(WORKSPACES_ROOT, projectSlug, relTarget, { mustExist: true });
      const stat = fs.lstatSync(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw cloneFailure(502);
    }
    resolveContainedPath(WORKSPACES_ROOT, projectSlug, relTarget, { mustExist: true });
  }

  return new Promise((resolve, reject) => {
    let timedOut = false;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    const cloneArgs = ['clone', ...(fullHistory ? [] : ['--depth', '1']), '--progress', '--', cleanUrl, target];
    const proc = spawn('git', gitArgs(cloneArgs), {
      cwd: '/',
      env: commandEnvironment(credential, cleanUrl),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', () => {});
    proc.stderr.on('data', (chunk: Buffer) => {
      const available = Math.max(0, 16 * 1024 - stderrBytes);
      if (available) {
        const accepted = chunk.subarray(0, available);
        stderrChunks.push(accepted);
        stderrBytes += accepted.length;
      }
    });
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, 300000);
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) {
        recordActivity(projectSlug, 'cloned', { userId });
        resolve({ target: relTarget });
      } else {
        const diagnostic = Buffer.concat(stderrChunks).toString('utf8');
        const failure = timedOut
          ? cloneFailure(504, 'CLONE_TIMEOUT', 'Git clone timed out. Check the remote connection and try again.')
          : /authentication failed|could not read username|invalid username or password|access denied|returned error: 40[13]/i.test(diagnostic)
            ? cloneFailure(401, 'CLONE_AUTH_FAILED', 'The remote rejected authentication. Save a valid access token for this host and try again.')
            : /could not resolve host|failed to connect|connection timed out|network is unreachable/i.test(diagnostic)
              ? cloneFailure(502, 'CLONE_NETWORK_FAILED', 'Could not reach the Git host. Check the host name and network connection.')
              : /repository not found|not found/i.test(diagnostic)
                ? cloneFailure(404, 'CLONE_REPOSITORY_NOT_FOUND', 'The repository was not found or your account cannot access it.')
                : cloneFailure(502);
        console.warn(`[git] clone failed for '${projectSlug}'`, code ?? 'unknown', timedOut ? 'timeout' : failure.code);
        reject(failure);
      }
    });
    proc.on('error', () => {
      clearTimeout(timer);
      console.warn(`[git] clone could not be started for '${projectSlug}'`);
      reject(cloneFailure(503));
    });
  });
}

function repoName(url: string): string {
  const cleaned = url.replace(/\/+$/, '').replace(/\.git$/i, '');
  const name = cleaned.split('/').pop() || cleaned.split(':').pop() || 'repo';
  return name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'repo';
}

/**
 * Workspace-relative form of an intended clone target, refusing anything that
 * is not a single plain segment under the workspace.
 *
 * `repoName` filters to `[a-zA-Z0-9._-]`, which still KEEPS dots — so
 * `https://h/x/..` yields `..`, and `path.join(base, '..')` resolved to the
 * PARENT of the workspace: `git clone` would then create the repository
 * outside the project (the janitor, not containment, is what keeps that from
 * becoming a live project dir). The empty string is the documented "clone into
 * the workspace root" case and is legal here.
 */
function relativeCloneTarget(base: string, target: string): string {
  const rel = path.relative(base, target).split(path.sep).join('/');
  if (rel === '') return '';
  if (rel === '.' || rel === '..' || rel.startsWith('../') || rel.includes('/../')) {
    throw new HttpError(400, 'Clone target is outside the project workspace');
  }
  return rel;
}

/**
 * Is `p` an existing symlink / Windows junction? Used to refuse writing
 * THROUGH one; a missing path is not a link.
 */
function isLinkAt(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Recursively copy one workspace dir into another (all files, incl. dotfiles).
 *
 * `lstat`, never `stat`: a source entry that is a symlink/junction must be
 * SKIPPED, not followed. `stat` resolved the link and copied whatever it
 * pointed at, so a single planted `x -> /app/data` inside a project copied the
 * whole data directory (secrets, users.json) into the duplicate's workspace —
 * which the duplicate's own editor could then read, download and exfiltrate.
 * The destination is link-checked too, so the copy cannot be steered through a
 * link that appeared mid-run.
 *
 * Exported for the regression test that proves the skip (a duplicate needs a
 * Docker daemon; this walker does not).
 */
export function copyWorkspaceTree(srcDir: string, dstDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  // The destination ROOT must be real. A link here would redirect the whole
  // copy (mkdirSync on an existing junction succeeds, so every copyFileSync
  // below would land in the link's target) — that is the mirror image of the
  // source-side skip and the reason the check cannot live in the per-entry
  // catch. Thrown, not skipped: a linked destination means the duplicate is
  // writing somewhere nobody chose.
  let dstStat: fs.Stats;
  try {
    dstStat = fs.lstatSync(dstDir);
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err;
    fs.mkdirSync(dstDir, { recursive: true });
    return copyWorkspaceTree(srcDir, dstDir);
  }
  if (dstStat.isSymbolicLink()) {
    throw new HttpError(400, 'Duplicate destination is not a real directory');
  }
  if (!dstStat.isDirectory()) {
    throw new HttpError(400, 'Duplicate destination is not a directory');
  }
  for (const entry of fs.readdirSync(srcDir)) {
    try {
      const s = path.join(srcDir, entry);
      const d = path.join(dstDir, entry);
      const st = fs.lstatSync(s);
      // Never FOLLOW a link: copying its content would materialise whatever it
      // points at inside the new workspace (an exfiltration primitive), so it is
      // skipped entirely rather than dereferenced.
      if (st.isSymbolicLink()) continue;
      // Same on the destination side: a planted link must not receive our copy.
      if (isLinkAt(d)) continue;
      if (st.isDirectory()) {
        copyWorkspaceTree(s, d);
      } else if (st.isFile()) {
        fs.copyFileSync(s, d);
      }
    } catch {
      /* skip unreadable/broken entries — never fail the duplicate over one file */
    }
  }
}

export interface DuplicateSpec {
  name?: string;
  slug?: string;
  description?: string;
  ports?: number[];
}

/**
 * Duplicate a project: create a brand-new project that inherits the source's
 * image and env, carries over its workspace files, its developer notes and its
 * planning canvas, and gets a fresh meta store with the copying user as owner. Host ports are
 * intentionally NOT inherited (the caller supplies fresh ones) so both
 * containers can run side by side. The new container is provisioned and
 * started just like a normal create.
 */
export async function duplicateProject(
  sourceSlug: string,
  spec: DuplicateSpec = {},
  userId?: string
): Promise<ProjectInfo> {
  const srcSlug = validateProjectSlug(sourceSlug);
  const srcMeta = loadMeta(srcSlug);
  if (!srcMeta) throw new HttpError(404, `Project '${sourceSlug}' not found`);

  // Both ends of the copy are resolved through the shared containment
  // primitive: the source dir must be real (a link here would make "copy the
  // project" copy its target instead) and the destination is the fresh dir
  // createProject just provisioned.
  const srcDir = resolveContainedPath(WORKSPACES_ROOT, srcSlug, '', { mustExist: true });
  if (!fs.existsSync(srcDir)) {
    throw new HttpError(404, `Project workspace '${sourceSlug}' not found`);
  }

  // Determine the new project's identity (name + slug).
  const name = (spec.name ? String(spec.name).trim() : srcMeta.name || sourceSlug) || sourceSlug;
  const providedSlug = spec.slug ? String(spec.slug).trim().toLowerCase() : '';
  const baseSlug = providedSlug || sanitizeSlug(name);

  // Make sure the derived slug is unique before provisioning anything.
  let newSlug = baseSlug;
  let n = 1;
  while (await getProject(newSlug)) {
    newSlug = `${baseSlug}-${n}`;
    n += 1;
  }

  // Provision the new project (container + empty workspace + fresh meta).
  // It inherits the source's runtime image/env (no host-port conflict —
  // ports are NOT carried over; the caller supplies fresh ones so the two
  // containers can run side by side).
  const created = await createProject({
    name,
    slug: newSlug,
    description: spec.description !== undefined ? String(spec.description).trim() || undefined : srcMeta.description,
    image: srcMeta.image,
    ports: (spec.ports && spec.ports.length > 0) ? spec.ports : undefined,
    env: srcMeta.env,
    limits: srcMeta.limits,
  }, userId);

  // Carry the source workspace files into the new project.
  const dstDir = resolveContainedPath(WORKSPACES_ROOT, created.slug, '', { mustExist: true });
  copyWorkspaceTree(srcDir, dstDir);

  // Carry over the developer notes (ideas/bugs/goals).
  const srcNotes = loadNotes(srcSlug);
  if (srcNotes.items.length > 0) {
    try {
      saveNotes(created.slug, srcNotes);
    } catch {
      /* notes are best-effort — never fail the duplicate over them */
    }
  }

  // Carry over the visual planning canvas (only when the board is non-empty).
  const srcCanvas = loadCanvas(srcSlug);
  if (srcCanvas.nodes.length > 0 || srcCanvas.edges.length > 0) {
    try {
      saveCanvas(created.slug, srcCanvas);
    } catch {
      /* canvas is best-effort — never fail the duplicate over it */
    }
  }

  recordActivity(created.slug, 'duplicated', { userId });
  // Workspace files + canvas landed after createProject's own invalidation —
  // refresh once more so the copy's canvasEditedAt is immediately accurate.
  invalidateProjectsCache();

  return created;
}
