import { capturePostLoginRoute } from './lib/post-login-route';

export interface ProjectLimits {
  cpu?: string | null;
  memory?: string | null;
}

export interface ServeState {
  enabled: boolean;
  port?: number;
  hostPort?: string;
  url?: string;
  active: boolean;
  error?: string | null;
}

export type WorkspaceNodeChannel = 'lts' | 'current';

export interface WorkspaceToolchainDeclared {
  ubuntuVersionId: string;
  nodeMajor: number;
  nodeChannel: WorkspaceNodeChannel;
}

export interface WorkspaceToolchainActual extends WorkspaceToolchainDeclared {
  ubuntuPrettyName: string;
  node: string;
  npm: string;
  dockerCli: boolean;
}

export type WorkspaceImageSource = 'container-marker' | 'image-label' | 'unavailable';
export type WorkspaceImageDrift = 'ok' | 'declared_actual_mismatch' | 'target_mismatch' | 'unknown';

export interface WorkspaceDaemonVersion {
  version: string;
  apiVersion: string;
}

export interface WorkspaceImageProjectState {
  slug: string;
  containerId: string | null;
  imageId: string | null;
  imageCurrent: boolean;
  running: boolean;
}

export interface LastWorkspaceRefresh {
  at: string;
  ok: boolean;
  durationMs: number;
  buildId: string | null;
  errorCode: string | null;
}

export interface WorkspaceImageDetails {
  name: string;
  installed: boolean;
  imageId: string | null;
  buildId: string | null;
  builtAt: string | null;
  stale: boolean;
  declared: WorkspaceToolchainDeclared | null;
  actual: WorkspaceToolchainActual | null;
  source: WorkspaceImageSource;
  drift: WorkspaceImageDrift;
  reasons: string[];
}

export interface WorkspaceImageStatus {
  workspaceImage: WorkspaceImageDetails;
  daemon: WorkspaceDaemonVersion | null;
  projects: WorkspaceImageProjectState[];
  lastRefresh: LastWorkspaceRefresh | null;
  checkedAt: string;
}

export interface WorkspaceImageRefreshResult {
  status: 'ok';
  lastRefresh: LastWorkspaceRefresh;
}

export interface Project {
  id: string;
  name: string;
  slug: string;
  description?: string;
  /** Optional project identity image. Runtime Docker `image` is intentionally not used. */
  logoUrl?: string;
  status: 'running' | 'stopped' | 'created' | 'missing';
  containerId?: string;
  hostPorts?: Record<string, string>;
  createdAt?: string;
  image?: string;
  ports?: number[];
  env?: Record<string, string>;
  limits?: ProjectLimits;
  liveLimits?: ProjectLimits;
  activity?: { action: string; at: string; userId?: string }[];
  ownerId?: string;
  /** Resolved owner identity (enriched on the project list). */
  owner?: { id: string; username: string; displayName?: string; avatarExt?: 'png' | 'jpg' | 'webp' } | null;
  members?: { userId: string; role: 'admin' | 'editor' | 'viewer'; addedAt: string; username?: string; displayName?: string; avatarExt?: 'png' | 'jpg' | 'webp' }[];
  canvasEditedAt?: string | null;
  tags?: string[];
  /** Last detected container crash — red chip/banner until cleared. */
  crash?: CrashInfo;
  /** Static-site serve config; config-only on lists (active:false), live probe on detail. */
  serve?: ServeState;
  imageCurrent?: boolean;
}

/**
 * Whether a user may open a project workspace (opencode, and anything else that
 * runs against the project container) — a client mirror of
 * `decideProjectAccess(userId, role, meta, 'editor')` in
 * backend/src/services/access-core.ts, used only to keep the UI honest so a
 * viewer is never offered a picker entry that ends in a 403.
 *
 * The list payload really does carry `ownerId`/`members` (docker-manager
 * attaches them before `publicProjects()` strips `env` only), so this needs no
 * extra request. Keep the legacy branch in sync with the backend.
 */
export function canOpenProjectWorkspace(
  user: { id: string; role: string; permissions?: UserPermissions } | null | undefined,
  project: Pick<Project, 'ownerId' | 'members'>,
): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  // System editors are global writers: write-level on every project.
  if (user.role === 'editor') return true;
  // Legacy projects with no membership data stay open to all authed users.
  if (!project.ownerId && !(project.members && project.members.length > 0)) return true;
  if (project.ownerId === user.id) return true;
  const member = (project.members || []).find((m) => m.userId === user.id);
  return !!member && (member.role !== 'viewer' || user.permissions?.projectWrite === true);
}

/** Container-crash record set by the server-side detector. */
export interface CrashInfo {
  at: string;
  reason: 'exited' | 'oom' | 'restart';
  exitCode?: number;
  /** restart count recorded for a silent auto-restart crash. */
  restarted?: number;
  startedAt?: string;
}

/** Badge title text for a detected crash. */
export const crashTitle = (c: CrashInfo): string =>
  `Crashed ${new Date(c.at).toLocaleString()} — ${c.reason}${c.exitCode != null ? ` (exit ${c.exitCode})` : ''}${c.restarted ? ` — was auto-restarted ×${c.restarted}` : ''}`;

/** Localized short crash summary for the project banner. `t` resolves
 *  `project.crashAt` / `project.crashTitleReasons.<reason>` / `project.crashWasRestarted`. */
export const crashSummary = (
  c: CrashInfo,
  t: (key: string, params?: Record<string, string | number>) => string,
): string => {
  const reason = t(`project.crashTitleReasons.${c.reason}`);
  const exit = c.exitCode != null ? ` (exit ${c.exitCode})` : '';
  const restarts = c.restarted ? ` — ${t('project.crashWasRestarted', { n: c.restarted })}` : '';
  return `${t('project.crashAt', { time: new Date(c.at).toLocaleString() })} — ${reason}${exit}${restarts}`;
};

/** Per-project disk usage from GET /api/storage. */
export interface ProjectStorage {
  slug: string;
  name: string;
  workspaceBytes: number;
  snapshotBytes: number;
  workspaceTruncated?: boolean;
  container?: { writableBytes: number; rootFsBytes: number };
}

export interface DockerSystemDF {
  totalBytes: number;
  imagesBytes: number;
  containersBytes: number;
  volumesBytes: number;
  buildCacheBytes: number;
}

export interface StorageMetrics {
  generatedAt: string;
  dataDirBytes: number;
  totalWorkspaceBytes: number;
  totalSnapshotBytes: number;
  containerWritableBytes: number;
  docker: {
    system: DockerSystemDF | null;
    perProject: Record<string, { writableBytes: number; rootFsBytes: number }>;
  };
  projects: ProjectStorage[];
}

export interface ProjectStats {
  running: boolean;
  cpuPct: number;
  memBytes: number;
  memLimit: number;
  memPct: number;
  startedAt: string | null;
}

export interface PortHealth {
  port: string;
  hostPort: string;
  status: 'open' | 'refused' | 'timeout' | 'error';
  httpCode: number | null;
  ms: number;
}

interface FileEntryBase {
  path: string;
  mtime: string;
}

/** A real file — `size` is the file's own byte length. */
export interface FileFileEntry extends FileEntryBase {
  type: 'file';
  size: number;
}

/** A directory — billed as 0 bytes and never previewed. */
export interface FileDirEntry extends FileEntryBase {
  type: 'dir';
  size: number;
}

/**
 * `link` is a symlink / junction that survived `readdir`. It is listed (never
 * silently hidden) so the user can see and delete it, but the backend refuses
 * to read, write, rename or descend THROUGH it — delete is its only operation.
 *
 * `size` is the link's own `lstat` size, i.e. the LENGTH OF THE TARGET STRING,
 * never the target's content size. Never render it as "this file is N bytes".
 */
export interface FileLinkEntry extends FileEntryBase {
  type: 'link';
  size: number;
}

/**
 * A discriminated union, not a `type` string union: every consumer must narrow
 * on `type` before it can act on an entry, so a link can never fall through a
 * file branch. Exhaust every `switch (entry.type)` with
 * `default: return assertNeverFileEntry(entry)` — adding a fourth kind then
 * fails the build instead of silently manufacturing broken data.
 */
export type FileEntry = FileFileEntry | FileDirEntry | FileLinkEntry;

/**
 * Compile-time exhaustiveness guard. The parameter is `never`, so a switch that
 * misses a member fails to type-check with "Type '"file" | "dir" | "link"' is not
 * assignable to parameter of type 'never'"; at runtime it is a last-resort throw.
 */
export function assertNeverFileEntry(entry: never): never {
  throw new Error(`Unhandled workspace entry type: ${JSON.stringify((entry as { type?: unknown }).type)}`);
}

export interface FileListing {
  entries: FileEntry[];
  fileCount: number;
  dirCount: number;
  totalBytes: number;
  truncated: boolean;
}

export interface FilePreview {
  content: string;
  truncated: boolean;
  size: number;
  binary: boolean;
}

export interface ScriptRunResult {
  exitCode: number | null;
  output: string;
}

export interface ServerInfo {
  version: string;
  lanIp: string | null;
  tailscaleIp: string | null;
  basePort: number;
  dashboardHostPort: number;
  embeddedProxyPort: number;
  hostCpu: number;
  hostMemBytes: number;
  uptime: number;
  timestamp: string;
}

export type DashboardPortOperationStatus = 'queued' | 'running' | 'rolling_back' | 'succeeded' | 'failed';

export interface DashboardPortOperation {
  id: string;
  status: DashboardPortOperationStatus;
  stage: string;
  previousPort: number;
  targetPort: number;
  errorCode: string | null;
  updatedAt: string;
}

export interface DashboardPortManagerInfo {
  available: true;
  tls: boolean;
  latestOperation: DashboardPortOperation | null;
}

export const getDashboardPortManagerInfo = () =>
  api<DashboardPortManagerInfo>('/api/server/port-change');
export const startDashboardPortChange = (port: number, expectedPort: number) =>
  api<DashboardPortOperation>('/api/server/port-change', {
    method: 'POST',
    body: JSON.stringify({ port, expectedPort }),
  });
export const getDashboardPortChange = (operationId: string) =>
  api<DashboardPortOperation>(`/api/server/port-change/${encodeURIComponent(operationId)}`);

export interface IdeStatus {
  running: boolean;
  port: number;
}

export type ChatProvider = string;
export type ChatLanguage = 'auto' | 'ar' | 'en';
export type ProviderType = 'ollama' | 'openai' | 'anthropic' | 'gemini' | 'azure';

export interface ProviderBrief {
  id: string;
  name: string;
  type: ProviderType;
  enabled: boolean;
}

export interface ChatConfig {
  provider: ChatProvider;
  model: string;
  systemPrompt: string;
  language: ChatLanguage;
  temperature: number;
  models: string[];
  providers: ProviderBrief[];
}

export interface IndexStats {
  files: number;
  chunks: number;
  rebuilt: boolean;
  builtAt: string | null;
}

export interface ChatContext {
  slug: string;
  text: string;
  truncated: boolean;
  indexStats?: IndexStats;
}

export interface OpencodeStatus {
  running: boolean;
  port: number;
}

export interface ProviderInfo {
  id: string;
  name: string;
  type: ProviderType;
  host: string;
  apiKeyMasked: string;
  enabled: boolean;
}

export interface KnownTemplate {
  name: string;
  type: ProviderType;
  host: string;
  keyPrefix?: string;
}

export interface DetectResult {
  provider: {
    name: string;
    host: string;
    type: ProviderType;
    modelCount: number;
  } | null;
  tried: string[];
}

export interface ProviderTestResult {
  ok: boolean;
  status?: number;
  modelCount?: number;
  verified?: boolean;
  error?: string;
}

function getAuthToken(): string | null {
  try {
    return localStorage.getItem('wsd.token');
  } catch {
    return null;
  }
}

// ── Providers unlock token (second-layer lock) ────────────────
// Stored in localStorage (not sessionStorage): the 30-minute expiry
// timestamp still time-boxes it, while the `storage` event lets all open
// tabs stay in sync about the lock state.
export const UNLOCK_KEY = 'wsd.providers.unlock';

export interface UnlockState {
  token: string;
  /** epoch ms when the unlock expires */
  expiresAt: number;
}

export function getProvidersUnlock(): UnlockState | null {
  try {
    const raw = localStorage.getItem(UNLOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UnlockState;
    if (!parsed?.token || !parsed?.expiresAt || Date.now() >= parsed.expiresAt) {
      localStorage.removeItem(UNLOCK_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function setProvidersUnlock(token: string, expiresInSec: number): void {
  try {
    localStorage.setItem(UNLOCK_KEY, JSON.stringify({ token, expiresAt: Date.now() + expiresInSec * 1000 }));
  } catch { /* storage unavailable */ }
}

export function clearProvidersUnlock(): void {
  try {
    localStorage.removeItem(UNLOCK_KEY);
  } catch { /* ignore */ }
}

/** "Lock now" — invalidate every outstanding unlock token server-side. */
export const relockProviders = () =>
  api<{ ok: boolean; locked: boolean }>('/api/providers/relock', { method: 'POST' });

// ── Two-factor authentication (TOTP) ──────────────────────────

export const getTotpStatus = () =>
  api<{ enabled: boolean }>('/api/auth/2fa/status');

/** Enrollment step 1: fresh pending secret + provisioning URI for the app. */
export const totpSetup = () =>
  api<{ secret: string; uri: string }>('/api/auth/2fa/setup', { method: 'POST' });

/** Enrollment step 2: activate once the authenticator proves it works. */
export const totpEnable = (code: string) =>
  api<{ ok: boolean }>('/api/auth/2fa/enable', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });

/** Turn 2FA off — requires the account password (sudo-style re-auth). */
export const totpDisable = (accountPassword: string) =>
  api<{ ok: boolean }>('/api/auth/2fa/disable', {
    method: 'POST',
    body: JSON.stringify({ accountPassword }),
    skipAuthRedirect: true,
  });

/** Sign out of every session across all devices. */
export const apiLogoutAll = (accountPassword: string) =>
  api<{ ok: boolean }>('/api/auth/logout-all', {
    method: 'POST',
    body: JSON.stringify({ accountPassword }),
    skipAuthRedirect: true,
  });

export type ApiError = Error & { status?: number; code?: string; retryAfter?: number };

type ApiInit = RequestInit & { skipAuthRedirect?: boolean };

/**
 * The session is gone: remember the interrupted route, drop the token and
 * bounce to /login. `wsd:session-expired` clears the in-memory session in
 * AuthProvider — without it the shell keeps a signed-out user in memory and
 * ping-pongs the dead route against /login instead of ever showing the login.
 */
function sessionExpired(): void {
  capturePostLoginRoute();
  localStorage.removeItem('wsd.token');
  window.dispatchEvent(new Event('wsd:session-expired'));
  window.location.hash = '/login';
}

async function api<T>(path: string, init?: ApiInit): Promise<T> {
  const merged: RequestInit = { ...init };
  const existingHeaders = new Headers(merged.headers || {});
  if (!existingHeaders.has('Authorization')) {
    const token = getAuthToken();
    if (token) existingHeaders.set('Authorization', `Bearer ${token}`);
  }
  // Providers-lock scoped token — attached opportunistically; the server
  // ignores it on unlocked routes.
  if (!existingHeaders.has('X-Providers-Unlock')) {
    const unlock = getProvidersUnlock();
    if (unlock) existingHeaders.set('X-Providers-Unlock', unlock.token);
  }
  if (!existingHeaders.has('Content-Type') && !(merged.body instanceof FormData)) {
    existingHeaders.set('Content-Type', 'application/json');
  }
  merged.headers = existingHeaders;

  const res = await fetch(path, merged);
  let data: any = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    if (res.status === 403 && data?.error === 'providers_locked') {
      clearProvidersUnlock();
    }
    // A 401 normally means the session died — but intentional password
    // checks (providers unlock, sudo re-auth endpoints) opt out via
    // skipAuthRedirect so a wrong password surfaces inline instead of
    // logging the whole app out.
    if (res.status === 401 && !init?.skipAuthRedirect) {
      sessionExpired();
      throw new Error('Session expired');
    }
    const err = new Error(data?.error || `Request failed (HTTP ${res.status})`) as ApiError;
    err.code = data?.code || data?.error;
    if (data?.message && data?.error) err.message = `${data.error}: ${data.message}`;
    err.status = res.status;
    const retryAfter = res.headers.get('Retry-After');
    if (retryAfter !== null) {
      const seconds = Number(retryAfter.trim());
      if (Number.isFinite(seconds) && seconds >= 0) {
        err.retryAfter = seconds;
      } else {
        const at = Date.parse(retryAfter);
        if (Number.isFinite(at)) err.retryAfter = Math.max(0, Math.ceil((at - Date.now()) / 1000));
      }
    }
    throw err;
  }
  return data as T;
}

export const listProjects = () => api<{ projects: Project[] }>('/api/projects');
/** Disk-usage metrics (server-side TTL cache; `fresh` forces a rescan). */
export const getStorageMetrics = (fresh = false) =>
  api<StorageMetrics>(`/api/storage${fresh ? '?fresh=1' : ''}`);

export const getWorkspaceImageStatus = (fresh = false) =>
  api<WorkspaceImageStatus>(`/api/workspace-image/status${fresh ? '?fresh=1' : ''}`);

export const refreshWorkspaceImage = () =>
  api<WorkspaceImageRefreshResult>('/api/workspace-image/refresh', {
    method: 'POST',
  });

export const getProject = (slug: string) => api<{ project: Project }>(`/api/projects/${slug}`);
export const createProject = (body: { name: string; description?: string; ports?: number[]; env?: Record<string, string>; limits?: ProjectLimits }) =>
  api<{ project: Project }>('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export const duplicateProject = (slug: string, body: { name: string; description?: string; ports?: number[] }) =>
  api<{ project: Project }>(`/api/projects/${encodeURIComponent(slug)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export const startProject = (slug: string) =>
  api<{ project: Project }>(`/api/projects/${slug}/start`, { method: 'POST' });
export const stopProject = (slug: string) =>
  api<{ project: Project }>(`/api/projects/${slug}/stop`, { method: 'POST' });

/** Manually dismiss the crash badge (editor+) — clears meta.crash server-side. */
export const clearProjectCrash = (slug: string) =>
  api<{ ok: boolean }>(`/api/projects/${slug}/crash-clear`, { method: 'POST' });

export const updateProjectTags = (slug: string, tags: string[]) =>
  api<{ tags: string[] }>(`/api/projects/${encodeURIComponent(slug)}/tags`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tags }),
  });

export const deleteProject = (slug: string) =>
  api<{ ok: boolean }>(`/api/projects/${slug}`, { method: 'DELETE' });

/** Download a project snapshot (tar.gz of workspace + notes + meta) as a Blob. */
export async function exportProjectSnapshot(slug: string): Promise<{ blob: Blob; filename: string }> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const unlock = getProvidersUnlock();
  if (unlock) headers['X-Providers-Unlock'] = unlock.token;
  const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/export`, { headers });
  if (!res.ok) {
    let msg = `Request failed (HTTP ${res.status})`;
    try {
      const d = await res.json();
      if (d?.error) msg = d.error;
    } catch {
      /* non-JSON body */
    }
    if (res.status === 401) {
      sessionExpired();
    }
    const err = new Error(msg) as ApiError;
    err.status = res.status;
    throw err;
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename="([^"]+)"/);
  return { blob, filename: m ? m[1] : `madar-${slug}.tar.gz` };
}

/** Download a project's workspace files as a ZIP archive. */
export async function exportProjectZip(slug: string): Promise<{ blob: Blob; filename: string }> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const unlock = getProvidersUnlock();
  if (unlock) headers['X-Providers-Unlock'] = unlock.token;
  const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/zip`, { headers });
  if (!res.ok) {
    let msg = `Request failed (HTTP ${res.status})`;
    try {
      const d = await res.json();
      if (d?.error) msg = d.error;
    } catch {
      /* non-JSON body */
    }
    if (res.status === 401) {
      sessionExpired();
    }
    const err = new Error(msg) as ApiError;
    err.status = res.status;
    throw err;
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename="([^"]+)"/);
  return { blob, filename: m ? m[1] : `${slug}.zip` };
}

/** Restore a snapshot upload as a brand-new project (never overwrites). */
export const importProjectSnapshot = (file: File) => {
  const fd = new FormData();
  fd.append('file', file, file.name);
  return api<{ project: Project }>('/api/projects/import', { method: 'POST', body: fd });
};

// ── Snapshot automation (scheduled server-side backups) ──────────────────
export interface SnapshotEntry {
  file: string;
  size: number;
  at: string;
}
export interface SnapshotSchedule {
  enabled: boolean;
  intervalMin: number;
  keep: number;
  lastSnapshotAt: string | null;
}
export const getProjectSnapshots = (slug: string) =>
  api<{ snapshots: SnapshotEntry[] }>(`/api/projects/${encodeURIComponent(slug)}/snapshots`);
export const getSnapshotSchedule = (slug: string) =>
  api<SnapshotSchedule>(`/api/projects/${encodeURIComponent(slug)}/snapshots/config`);
export const setSnapshotSchedule = (
  slug: string,
  body: { enabled?: boolean; intervalMin?: number; keep?: number },
) =>
  api<SnapshotSchedule>(`/api/projects/${encodeURIComponent(slug)}/snapshots/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export const captureSnapshotNow = (slug: string) =>
  api<{ snapshot: SnapshotEntry }>(`/api/projects/${encodeURIComponent(slug)}/snapshots`, { method: 'POST' });
export const deleteStoredSnapshot = (slug: string, file: string) =>
  api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(slug)}/snapshots/${encodeURIComponent(file)}`, {
    method: 'DELETE',
  });
export const restoreStoredSnapshot = (slug: string, file: string) =>
  api<{ project: Project }>(`/api/projects/${encodeURIComponent(slug)}/snapshots/${encodeURIComponent(file)}/restore`, {
    method: 'POST',
  });
/** Download a stored server-side snapshot as a Blob. */
export async function downloadStoredSnapshot(slug: string, file: string): Promise<{ blob: Blob; filename: string }> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const unlock = getProvidersUnlock();
  if (unlock) headers['X-Providers-Unlock'] = unlock.token;
  const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/snapshots/${encodeURIComponent(file)}`, { headers });
  if (!res.ok) {
    let msg = `Request failed (HTTP ${res.status})`;
    try {
      const d = await res.json();
      if (d?.error) msg = d.error;
    } catch {
      /* non-JSON body */
    }
    if (res.status === 401) {
      sessionExpired();
    }
    const err = new Error(msg) as ApiError;
    err.status = res.status;
    throw err;
  }
  const blob = await res.blob();
  return { blob, filename: file };
}

// ── Project intelligence digests (scheduled AI summaries) ─────────────────
export type DigestTrigger = 'schedule' | 'manual';
export type DigestStatus = 'running' | 'done' | 'failed';

/** One stored digest. `summary`/`blockers`/`nextSteps` are LLM output derived
 *  from untrusted workspace content — render as text, never as HTML. */
export interface DigestEntry {
  id: string;
  createdAt: string;
  finishedAt?: string;
  durationMs?: number;
  trigger: DigestTrigger;
  status: DigestStatus;
  summary: string;
  blockers: string[];
  nextSteps: string[];
  error?: string;
  provider?: string;
  model?: string;
  tokens?: number | null;
  cost?: number | null;
  actorName?: string;
}
export interface DigestConfig {
  enabled: boolean;
  intervalMin: number;
  lastDigestAt: string | null;
}
export const getDigestConfig = (slug: string) =>
  api<DigestConfig>(`/api/projects/${encodeURIComponent(slug)}/digests/config`);
export const setDigestConfig = (slug: string, patch: { enabled?: boolean; intervalMin?: number }) =>
  api<DigestConfig>(`/api/projects/${encodeURIComponent(slug)}/digests/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
export const listDigests = (slug: string) =>
  api<{ entries: DigestEntry[]; total: number }>(`/api/projects/${encodeURIComponent(slug)}/digests`);
export const generateDigest = (slug: string) =>
  api<{ digest: { id: string; status: DigestStatus } }>(
    `/api/projects/${encodeURIComponent(slug)}/digests`,
    { method: 'POST' },
  );
export const deleteDigest = (slug: string, id: string) =>
  api<{ ok: boolean }>(
    `/api/projects/${encodeURIComponent(slug)}/digests/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );

// ── Planning suggestions (rule-based) ────────────────────────────────────
export type SuggestionKind =
  | 'goal_without_task'
  | 'untracked_idea'
  | 'stale_bug'
  | 'orphan_card'
  | 'duplicate_item'
  | 'empty_board';
export type SuggestionSeverity = 'high' | 'med' | 'low';
export type SuggestionSource = 'rule' | 'ai';
export type SuggestionTarget = 'note' | 'canvas';

/** One rule-based planning suggestion. `title`/`rationale`/`payload.text` are
 *  derived from user notes/canvas — render as text, never as HTML. */
export interface Suggestion {
  id: string;
  key: string;
  kind: SuggestionKind;
  severity: SuggestionSeverity;
  title: string;
  rationale: string;
  source: SuggestionSource;
  target: SuggestionTarget;
  payload: { text: string; kind?: NoteKind };
  refs: string[];
  createdAt: string;
}
export const listSuggestions = (slug: string) =>
  api<{ items: Suggestion[]; total: number }>(
    `/api/projects/${encodeURIComponent(slug)}/suggestions`,
  );
// The list is recomputed server-side on every GET, so there is deliberately no
// refresh route: a "refresh" is a plain listSuggestions() re-fetch.
export const dismissSuggestion = (slug: string, key: string) =>
  api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(slug)}/suggestions/dismiss`, {
    method: 'POST',
    body: JSON.stringify({ key }),
  });
export const acceptSuggestion = (slug: string, key: string) =>
  api<{ ok: boolean; landed: { target: SuggestionTarget; id: string } }>(
    `/api/projects/${encodeURIComponent(slug)}/suggestions/accept`,
    { method: 'POST', body: JSON.stringify({ key }) },
  );

// ── Project notes (ideas / bugs / goals) ─────────────────────────────────
export type NoteKind = 'idea' | 'bug' | 'goal';
export interface NoteItem {
  id: string;
  text: string;
  kind: NoteKind;
  done: boolean;
  createdAt: string;
}
export const getProjectNotes = (slug: string) =>
  api<{ items: NoteItem[] }>(`/api/projects/${encodeURIComponent(slug)}/notes`);
export const saveProjectNotes = (slug: string, items: NoteItem[]) =>
  api<{ items: NoteItem[] }>(`/api/projects/${encodeURIComponent(slug)}/notes`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  });

// ── Project activity feed ───────────────────────────────────────────────
export type ActivityDetails = Record<string, string | number | boolean | string[] | null | undefined>;

export interface ProjectActivityEntry {
  id: string;
  action: string;
  at: string;
  /** Actor identity — absent on automated/system events (render "System"). */
  userId?: string;
  actorName?: string;
  actorDisplayName?: string;
  actorAvatarExt?: 'png' | 'jpg' | 'webp';
  /** Action-specific payload — numbers, strings or string arrays. */
  details?: ActivityDetails;
}

export interface ProjectActivityPage {
  entries: ProjectActivityEntry[];
  total: number;
}

export const getProjectActivity = (slug: string, limit = 50, offset = 0) =>
  api<ProjectActivityPage>(
    `/api/projects/${encodeURIComponent(slug)}/activity?limit=${limit}&offset=${offset}`
  );

// ── File reviews (code-review threads) ──────────────────────────────────
export type ReviewStatus = 'open' | 'resolved';
export interface ReviewComment {
  id: string;
  text: string;
  userId: string;
  username: string;
  createdAt: string;
  actorDisplayName?: string;
  actorAvatarExt?: 'png' | 'jpg' | 'webp';
}
export interface ReviewThread {
  id: string;
  path: string;
  status: ReviewStatus;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  comments: ReviewComment[];
  fileExists: boolean;
  actorDisplayName?: string;
  actorAvatarExt?: 'png' | 'jpg' | 'webp';
  summary?: { commentCount: number; lastActivityAt: string };
}
export interface ReviewsPage {
  threads: ReviewThread[];
  counts: { open: number; resolved: number; total: number };
}
export const getProjectReviews = (slug: string) =>
  api<ReviewsPage>(`/api/projects/${encodeURIComponent(slug)}/reviews`);
export const createReviewThread = (slug: string, body: { path: string; text: string }) =>
  api<{ thread: ReviewThread }>(`/api/projects/${encodeURIComponent(slug)}/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export const addReviewComment = (slug: string, threadId: string, text: string) =>
  api<{ thread: ReviewThread }>(
    `/api/projects/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(threadId)}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    },
  );
export const setReviewStatus = (slug: string, threadId: string, status: ReviewStatus) =>
  api<{ thread: ReviewThread }>(
    `/api/projects/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(threadId)}/status`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    },
  );
export const deleteReviewThread = (slug: string, threadId: string) =>
  api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
  });
export const deleteReviewComment = (slug: string, threadId: string, commentId: string) =>
  api<{ thread: ReviewThread }>(
    `/api/projects/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(threadId)}/comments/${encodeURIComponent(commentId)}`,
    { method: 'DELETE' },
  );

// ── Project canvas (visual planning) ────────────────────────────────────
export type CanvasNodeType = 'note' | 'card' | 'shape' | 'frame' | 'text' | 'image';
export type CanvasShapeKind = 'rect' | 'database' | 'server' | 'cloud' | 'api' | 'queue' | 'document' | 'actor';
export type CanvasColor = 'yellow' | 'blue' | 'red' | 'green';
export type CanvasTextAlign = 'left' | 'center' | 'right';

export interface CanvasNodeBase {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  section?: string;
  parent?: string;
}
export interface CanvasContentNodeBase extends CanvasNodeBase {
  text: string;
  color: CanvasColor;
}
export interface CanvasStandardNode extends CanvasContentNodeBase {
  type: 'note' | 'card';
  done?: boolean;
  fontSize?: number;
  textAlign?: CanvasTextAlign;
}
export interface CanvasShapeNode extends CanvasContentNodeBase {
  type: 'shape';
  shape: CanvasShapeKind;
  align?: CanvasTextAlign;
  fontSize?: number;
}
export interface CanvasFrameNode extends CanvasContentNodeBase {
  type: 'frame';
  fontSize?: number;
}
export interface CanvasTextNode extends CanvasContentNodeBase {
  type: 'text';
  fontSize?: number;
  textAlign?: CanvasTextAlign;
}
export interface CanvasImageNode extends CanvasNodeBase {
  type: 'image';
  src: string;
  alt?: string;
}
export type CanvasBackendNode =
  | CanvasStandardNode
  | CanvasShapeNode
  | CanvasFrameNode
  | CanvasTextNode
  | CanvasImageNode;

export interface CanvasNode extends CanvasNodeBase {
  type: CanvasNodeType;
  text?: string;
  color?: CanvasColor;
  done?: boolean;
  fontSize?: number;
  textAlign?: CanvasTextAlign;
  shape?: CanvasShapeKind;
  align?: CanvasTextAlign;
  src?: string;
  alt?: string;
}
export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  labelSize?: number;
}
export interface CanvasSection {
  id: string;
  name: string;
  color: CanvasColor;
}
export interface ProjectCanvas {
  version: 1;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  sections?: CanvasSection[];
  updatedAt: string | null;
}

export const CANVAS_MAX_NODES = 200;
export const CANVAS_MAX_EDGES = 400;
export const CANVAS_MAX_TEXT = 2000;
export const CANVAS_MAX_SECTIONS = 12;
export const CANVAS_MAX_OPS = 40;
export const CANVAS_MAX_FRAMES = 24;
export const CANVAS_EDGE_LABEL_MAX = 80;
export const CANVAS_FRAME_DEPTH_MAX = 4;
export const CANVAS_IMAGE_MAX_BYTES = 1048576;
export const CANVAS_IMAGE_MAX_DATA_URL_LEN = 1400000;
export const CANVAS_MAX_IMAGES = 6;
export const CANVAS_IMAGE_ALT_MAX = 120;

export interface CanvasNodePatch {
  text?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: CanvasColor;
  done?: boolean;
  section?: string | null;
  fontSize?: number;
  textAlign?: CanvasTextAlign;
  align?: CanvasTextAlign;
  shape?: CanvasShapeKind;
  alt?: string;
  parent?: string | null;
}

interface CanvasOpFields {
  id?: string;
  node?: CanvasNode;
  edge?: CanvasEdge;
  section?: CanvasSection;
  patch?: CanvasNodePatch;
  to?: 'front' | 'back';
  label?: string | null;
  labelSize?: number | null;
}
export type CanvasOp =
  | (CanvasOpFields & { op: 'node-add'; node: CanvasNode })
  | (CanvasOpFields & { op: 'node-patch'; id: string; patch: CanvasNodePatch })
  | (CanvasOpFields & { op: 'node-del'; id: string })
  | (CanvasOpFields & { op: 'node-z'; id: string; to: 'front' | 'back' })
  | (CanvasOpFields & { op: 'edge-add'; edge: CanvasEdge })
  | (CanvasOpFields & { op: 'edge-patch'; id: string; label?: string | null; labelSize?: number | null })
  | (CanvasOpFields & { op: 'edge-del'; id: string })
  | (CanvasOpFields & { op: 'sec-add'; section: CanvasSection })
  | (CanvasOpFields & { op: 'sec-del'; id: string });
export type CanvasOpType = CanvasOp['op'];

export interface CanvasOpsResponse {
  ok: true;
  updatedAt: string | null;
}
export interface CanvasOpsFrame {
  type: 'canvas-ops';
  ops: CanvasOp[];
  by?: string;
  at: string;
}
export interface CanvasUpdatedFrame {
  type: 'canvas-updated';
  updatedAt: string | null;
  by?: string;
  nodes?: number;
  edges?: number;
}

export const getProjectCanvas = (slug: string) =>
  api<ProjectCanvas>(`/api/projects/${encodeURIComponent(slug)}/canvas`);
export const saveProjectCanvas = (slug: string, doc: ProjectCanvas) =>
  api<ProjectCanvas>(`/api/projects/${encodeURIComponent(slug)}/canvas`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
export const sendProjectCanvasOps = (slug: string, ops: CanvasOp[]) =>
  api<CanvasOpsResponse>(`/api/projects/${encodeURIComponent(slug)}/canvas/ops`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ops }),
  });
export const getServerInfo = () => api<ServerInfo>('/api/server/info');
export const getIdeStatus = () => api<{ ide: IdeStatus }>('/api/ide/status');

export const getChatInfo = () => api<ChatConfig>('/api/chat/info');
export const getChatModels = (provider: ChatProvider) =>
  api<{ models: string[] }>(`/api/chat/models?provider=${provider}`);
export const getChatContext = (project: string) =>
  api<ChatContext>(`/api/chat/context?project=${encodeURIComponent(project)}`);
export const getOpencodeStatus = () => api<OpencodeStatus>('/api/opencode/status');
export const openOpencodeProject = (slug: string) =>
  api<{ ok: boolean; directory?: string }>('/api/opencode/open', {
    method: 'POST',
    body: JSON.stringify({ slug }),
  });

/**
 * Exchange the session for the embedded-surface proxy credential (an HttpOnly
 * cookie). code-server and opencode web are loopback-bound inside the server
 * container and reachable only through the authenticated proxy on
 * `WSD_EMBED_PROXY_PORT`, so the two tool pages must hold this cookie before
 * their iframes can load. Editor+ only — a viewer gets 403 here, exactly as the
 * proxy itself would refuse them.
 */
export const ensureEmbedSession = () =>
  api<{ ok: boolean; port: number; expiresIn: number }>('/api/embed/session', { method: 'POST' });

/**
 * Revoke the embedded-surface proxy credential. Called from the sign-out paths
 * so a shared browser cannot keep loading /ide and /opencode on the proxy for
 * the rest of the cookie's 12h life.
 *
 * Deliberately non-fatal: the route is optional (a backend without it answers
 * 404) and `keepalive` lets the request outlive the sign-out redirect, so every
 * caller must swallow a rejection — the local reset in clearEmbedSession() is
 * what actually makes the next frame mount safe.
 */
export const clearEmbedSessionCookie = () =>
  api<{ ok: boolean }>('/api/embed/session/clear', {
    method: 'POST',
    skipAuthRedirect: true,
    keepalive: true,
  });

// ── Opencode Studio ─────────────────────────────────────────────────────
export interface StudioItem {
  name: string;
  description: string;
  mode?: string;
  agent?: string;
}
export interface StudioVersionInfo {
  current: string;
  latest: string | null;
  upToDate: boolean | null;
  channelUnlocked: boolean;
  supportedMajors: number[];
  updateRunning: boolean;
}
export const listStudioAgents = () => api<{ agents: StudioItem[] }>('/api/opencode-studio/agents');
export const getStudioAgent = (name: string) =>
  api<{ name: string; content: string }>(`/api/opencode-studio/agents/${encodeURIComponent(name)}`);
export const saveStudioAgent = (name: string, content: string) =>
  api<{ ok: boolean }>(`/api/opencode-studio/agents/${encodeURIComponent(name)}`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
export const deleteStudioAgent = (name: string) =>
  api<{ ok: boolean }>(`/api/opencode-studio/agents/${encodeURIComponent(name)}`, { method: 'DELETE' });
export const listStudioSkills = () => api<{ skills: StudioItem[] }>('/api/opencode-studio/skills');
export const getStudioSkill = (name: string) =>
  api<{ name: string; content: string }>(`/api/opencode-studio/skills/${encodeURIComponent(name)}`);
export const saveStudioSkill = (name: string, content: string) =>
  api<{ ok: boolean }>(`/api/opencode-studio/skills/${encodeURIComponent(name)}`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
export const deleteStudioSkill = (name: string) =>
  api<{ ok: boolean }>(`/api/opencode-studio/skills/${encodeURIComponent(name)}`, { method: 'DELETE' });

export const listStudioCommands = () => api<{ commands: StudioItem[] }>('/api/opencode-studio/commands');

export const getStudioCommand = (name: string) =>
  api<{ name: string; content: string }>(`/api/opencode-studio/commands/${encodeURIComponent(name)}`);

export const saveStudioCommand = (name: string, content: string) =>
  api<{ ok: boolean }>(`/api/opencode-studio/commands/${encodeURIComponent(name)}`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });

export const deleteStudioCommand = (name: string) =>
  api<{ ok: boolean }>(`/api/opencode-studio/commands/${encodeURIComponent(name)}`, { method: 'DELETE' });

export const getStudioConfig = () => api<Record<string, unknown>>('/api/opencode-studio/config');
export const updateStudioConfig = (patch: Record<string, unknown>) =>
  api<Record<string, unknown>>('/api/opencode-studio/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
export const getStudioVersion = () => api<StudioVersionInfo>('/api/opencode-studio/version');

// ── Component updates (opencode + code-server) ────────────────
export type ApplyState =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'verifying-boot'
  | 'ok'
  | 'failed'
  | 'rollback';

export interface ComponentStatus {
  id: 'opencode' | 'code-server';
  current: string | null;
  latest: string | null;
  /** null = registry unreachable */
  upToDate: boolean | null;
  updateRunning: boolean;
  applyState: ApplyState;
  error?: string;
  /** true = a failed update was auto-rolled back to the previous version; false = the rollback itself also failed; absent = no rollback was attempted */
  rolledBack?: boolean;
  /** opencode: major gate; code-server: arch gate */
  channelUnlocked?: boolean;
  bootReapply?: 'running' | 'ok' | 'failed' | 'skipped';
  bootReapplyError?: string;
}

export interface UpdatesStatus {
  components: ComponentStatus[];
  checkedAt: string | null;
}

export interface UpdatesLog {
  log: string;
  truncated: boolean;
  bytes: number;
}

export const getUpdates = () => api<UpdatesStatus>('/api/updates');
export const checkUpdates = () => api<UpdatesStatus>('/api/updates/check', { method: 'POST' });
export const getUpdatesLog = () => api<UpdatesLog>('/api/updates/log');
export const applyUpdates = (accountPassword: string, component: 'opencode' | 'code-server' | 'all') =>
  api<{ ok: boolean }>('/api/updates/apply', {
    method: 'POST',
    body: JSON.stringify({ accountPassword, component }),
    // skipAuthRedirect so a wrong sudo password surfaces inline instead of
    // logging the whole session out (same contract as providers unlock).
    skipAuthRedirect: true,
  });

// ── Agent delegation (run a roster subagent on a project's workspace) ────
export type DelegateCapability = 'readonly' | 'write';
export type DelegationStatus = 'running' | 'done' | 'failed';

export interface DelegationResult {
  text: string;
  agent?: string;
  model?: string;
  finish?: string;
  cost?: number | null;
  tokens?: number | null;
  files?: string[];
}

export interface DelegationEntry {
  id: string;
  agent: string;
  capability: DelegateCapability;
  prompt: string;
  status: DelegationStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  userId?: string;
  actorName?: string;
  error?: string;
  result?: DelegationResult;
}

export interface DelegationActiveState {
  state: 'running';
  entryId: string;
  agent: string;
  startedAt: string;
  tail: string[];
}
export type DelegationState = DelegationActiveState | { state: 'idle' };

export const delegateStart = (slug: string, body: { agent: string; prompt: string }) =>
  api<{ id: string; agent: string; capability: DelegateCapability; status: 'running'; createdAt: string }>(
    `/api/opencode/delegate/${encodeURIComponent(slug)}`,
    { method: 'POST', body: JSON.stringify(body) },
  );
export const delegateStatus = (slug: string) =>
  api<DelegationState>(`/api/opencode/delegate/${encodeURIComponent(slug)}`);
export const delegateList = (slug: string) =>
  api<{ entries: DelegationEntry[]; total: number }>(
    `/api/opencode/delegate/${encodeURIComponent(slug)}/history`,
  );
export const delegateGet = (slug: string, id: string) =>
  api<DelegationEntry>(
    `/api/opencode/delegate/${encodeURIComponent(slug)}/history/${encodeURIComponent(id)}`,
  );
export const delegateDelete = (slug: string, id: string) =>
  api<{ ok: boolean }>(
    `/api/opencode/delegate/${encodeURIComponent(slug)}/history/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );

export type AgentPermission = 'none' | 'read' | 'bash' | 'full';

export interface AgentDef {
  id: string;
  name: string;
  icon: string;
  description: string;
  systemPrompt: string;
  provider?: string;
  model?: string;
  enabled: boolean;
  toolsEnabled: boolean;
  permission?: AgentPermission;
}

export interface AgentSession {
  chatId: string;
  agentId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export const listAgents = () => api<{ agents: AgentDef[] }>('/api/agents');
export const createAgent = (body: Partial<Omit<AgentDef, 'id'>>) =>
  api<{ agent: AgentDef }>('/api/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export const updateAgent = (id: string, patch: Partial<Omit<AgentDef, 'id'>>) =>
  api<{ agent: AgentDef }>(`/api/agents/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
export const deleteAgent = (id: string) =>
  api<{ ok: boolean }>(`/api/agents/${id}`, { method: 'DELETE' });

export const listAgentSessions = (agentId: string) =>
  api<{ sessions: AgentSession[] }>(`/api/agents/${agentId}/sessions`);
export const createAgentSession = (agentId: string, name?: string) =>
  api<{ session: AgentSession }>(`/api/agents/${agentId}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
export const deleteAgentSession = (agentId: string, chatId: string) =>
  api<{ ok: boolean }>(`/api/agents/${agentId}/sessions/${chatId}`, { method: 'DELETE' });
export const renameAgentSession = (agentId: string, chatId: string, name: string) =>
  api<{ session: AgentSession }>(`/api/agents/${agentId}/sessions/${chatId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

// ── Project-scoped AI chat (ws-chat + chat-sessions) ──────────

export interface ProjectChatSession {
  slug: string;
  chatId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastPreview: string;
}

export const listChatSessions = (project?: string) =>
  api<{ sessions: ProjectChatSession[] }>(
    `/api/chat/sessions${project ? `?project=${encodeURIComponent(project)}` : ''}`
  );
export const createChatSession = (project: string, name?: string) =>
  api<{ session: ProjectChatSession }>('/api/chat/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, name }),
  });
export const renameChatSession = (project: string, chatId: string, name: string) =>
  api<{ session: ProjectChatSession }>(
    `/api/chat/sessions/${chatId}?project=${encodeURIComponent(project)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }
  );
export const deleteChatSession = (project: string, chatId: string) =>
  api<{ ok: boolean }>(
    `/api/chat/sessions/${chatId}?project=${encodeURIComponent(project)}`,
    { method: 'DELETE' }
  );

export const updateChatConfig = (patch: Partial<ChatConfig>) =>
  api<ChatConfig>('/api/chat/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });


export const getLogs = (slug: string, tail = 200) =>
  api<{ logs: string }>(`/api/projects/${slug}/logs?tail=${tail}`);

export const getProviders = () =>
  api<{ providers: ProviderInfo[] }>('/api/providers');
export const getProviderTemplates = () =>
  api<{ templates: KnownTemplate[] }>('/api/providers/templates');
export const detectProvider = (body: { apiKey?: string; host?: string }) =>
  api<DetectResult>('/api/providers/detect', {
    method: 'POST',
    body: JSON.stringify(body),
  });
export const createProvider = (body: {
  name: string;
  host?: string;
  type?: ProviderType;
  apiKey?: string;
  enabled?: boolean;
}) =>
  api<{ provider: ProviderInfo }>('/api/providers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
export const updateProvider = (
  id: string,
  patch: { name?: string; host?: string; apiKey?: string; enabled?: boolean; type?: ProviderType }
) =>
  api<{ provider: ProviderInfo }>(`/api/providers/${id}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
export const deleteProvider = (id: string) =>
  api<{ ok: boolean }>(`/api/providers/${id}`, {
    method: 'DELETE',
  });
export const testProvider = (id: string) =>
  api<ProviderTestResult>(`/api/providers/${id}/test`, {
    method: 'POST',
  });

// ── Providers lock management ─────────────────────────────────
export const getProvidersLockStatus = () =>
  api<{ enabled: boolean }>('/api/providers-lock');
export const unlockProviders = (password: string) =>
  api<{ ok: boolean; unlocked?: boolean; unlockToken?: string; expiresInSec?: number }>('/api/providers/unlock', {
    method: 'POST',
    body: JSON.stringify({ password }),
    skipAuthRedirect: true,
  });
export const setProvidersPassword = (accountPassword: string, newPassword: string) =>
  api<{ ok: boolean; enabled: boolean; unlockToken?: string; expiresInSec?: number }>('/api/auth/providers-password', {
    method: 'POST',
    body: JSON.stringify({ accountPassword, newPassword }),
    skipAuthRedirect: true,
  });
export const removeProvidersPassword = (accountPassword: string) =>
  api<{ ok: boolean; enabled: boolean }>('/api/auth/providers-password', {
    method: 'DELETE',
    body: JSON.stringify({ accountPassword }),
    skipAuthRedirect: true,
  });

// ── Security activity / account activity ──────────────────────
export interface AuditEntry {
  ts: string;
  event: string;
  ok: boolean;
  ip?: string;
}
// Global security log — admin only (Settings → Security Activity).
export const getAuditLog = (limit = 50, offset = 0) =>
  api<{ entries: AuditEntry[]; total: number }>(`/api/auth/audit?limit=${limit}&offset=${offset}`);
// Account Activity — the signed-in user's OWN events (Profile).
export const getMyActivity = (limit = 50, offset = 0) =>
  api<{ entries: AuditEntry[]; total: number }>(`/api/auth/me/activity?limit=${limit}&offset=${offset}`);

// ── Settings backup ───────────────────────────────────────────
export interface BackupFile {
  kind: string;
  version: string;
  exportedAt: string;
  sanitized: boolean;
  data: Record<string, unknown>;
}
export const exportSettings = (accountPassword: string): Promise<BackupFile> =>
  api<BackupFile>('/api/settings/export', {
    method: 'POST',
    body: JSON.stringify({ accountPassword }),
    skipAuthRedirect: true,
  });
export const importSettings = (accountPassword: string, backup: unknown) =>
  api<{ ok: boolean; imported: Record<string, number>; skipped: number }>('/api/settings/import', {
    method: 'POST',
    body: JSON.stringify({ accountPassword, backup }),
    skipAuthRedirect: true,
  });

export function uploadFiles(
  slug: string,
  files: File[],
  folder?: string
): Promise<{ files: { name: string; path: string }[] }> {
  const fd = new FormData();
  const paths: Record<string, string> = {};
  const prefix = (folder || '').trim().replace(/^\/+|\/+$/g, '');
  for (const f of files) {
    fd.append('files', f, f.name);
    paths[f.name] = prefix ? `${prefix}/${f.name}` : f.name;
  }
  fd.append('paths', JSON.stringify(paths));
  return api(`/api/projects/${slug}/upload`, { method: 'POST', body: fd });
}

export const updateProject = (slug: string, patch: { name?: string; description?: string }) =>
  api<{ project: Project }>(`/api/projects/${slug}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
export const recreateProject = (slug: string) =>
  api<{ project: Project }>(`/api/projects/${slug}/recreate`, { method: 'POST' });
/** Fetch the project's env values (editor+ only; generic payloads omit env). */
export const getProjectEnv = (slug: string) =>
  api<{ env: Record<string, string> }>(`/api/projects/${slug}/env`);
export const setProjectEnv = (slug: string, env: Record<string, string>) =>
  api<{ env: Record<string, string>; needsRecreate: boolean }>(`/api/projects/${slug}/env`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ env }),
  });
export const setProjectPorts = (slug: string, ports: number[]) =>
  api<{ ports: number[]; needsRecreate: boolean }>(`/api/projects/${slug}/ports`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ports }),
  });
export const setProjectLimits = (slug: string, limits: Partial<ProjectLimits>) =>
  api<{ limits: ProjectLimits; needsRecreate: boolean }>(`/api/projects/${slug}/limits`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(limits),
  });
export const getServeStatus = (slug: string) =>
  api<{ serve: ServeState }>(`/api/projects/${slug}/serve`);
export const startServe = (slug: string, port?: number) =>
  api<{ serve: ServeState }>(`/api/projects/${slug}/serve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ port }),
  });
export const stopServe = (slug: string) =>
  api<{ serve: ServeState }>(`/api/projects/${slug}/serve/stop`, { method: 'POST' });
export const cloneProject = (slug: string, url: string, fullHistory = false) =>
  api<{ target: string }>(`/api/projects/${slug}/clone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, fullHistory }),
    signal: AbortSignal.timeout(310_000),
  });
export interface ProjectGitChange {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  originalPath?: string;
}
export interface ProjectGitRepository {
  path: string;
  branch: string | null;
  branches: string[];
  remoteBranches: string[];
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: ProjectGitChange[];
  diff: string;
  diffTruncated: boolean;
}
export const getProjectGit = (slug: string) =>
  api<{ repositories: ProjectGitRepository[] }>(`/api/projects/${slug}/git`);
export const pushProjectGit = (slug: string, repoPath: string) =>
  api<{ branch: string; upstream: string; output: string }>(`/api/projects/${slug}/git/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: repoPath }),
    signal: AbortSignal.timeout(130_000),
  });
export interface GitCredentialMeta {
  host: string;
  username: string;
}
export const getGitCredentials = (slug: string) =>
  api<{ credentials: GitCredentialMeta[] }>(`/api/projects/${slug}/git/credentials`);
export const saveGitCredential = (slug: string, host: string, username: string, password: string) =>
  api<{ credential: GitCredentialMeta }>(`/api/projects/${slug}/git/credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, username, password }),
  });
export const deleteGitCredential = (slug: string, host: string) =>
  api<{ ok: boolean; removed: boolean }>(`/api/projects/${slug}/git/credentials`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host }),
  });
const projectGitWrite = <T>(slug: string, action: string, body: Record<string, unknown>, timeout = 30_000) =>
  api<T>(`/api/projects/${slug}/git/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
export const stageProjectGit = (slug: string, repoPath: string, paths: string[]) =>
  projectGitWrite<{ paths: string[] }>(slug, 'stage', { path: repoPath, paths });
export const unstageProjectGit = (slug: string, repoPath: string, paths: string[]) =>
  projectGitWrite<{ paths: string[] }>(slug, 'unstage', { path: repoPath, paths });
export const commitProjectGit = (
  slug: string,
  repoPath: string,
  message: string,
  authorName: string,
  authorEmail: string,
) => projectGitWrite<{ branch: string | null; commit: string }>(
  slug,
  'commit',
  { path: repoPath, message, authorName, authorEmail },
);
export const pullProjectGit = (slug: string, repoPath: string) =>
  projectGitWrite<{ branch: string; upstream: string; output: string }>(
    slug,
    'pull',
    { path: repoPath },
    130_000,
  );
export const fetchProjectGit = (slug: string, repoPath: string) =>
  projectGitWrite<{ remote: string }>(
    slug,
    'fetch',
    { path: repoPath },
    130_000,
  );
export const checkoutProjectGitBranch = (
  slug: string,
  repoPath: string,
  branch: string,
  create: boolean,
  remoteBranch?: string,
) => projectGitWrite<{ branch: string }>(
  slug,
  'branch',
  { path: repoPath, branch, create, ...(remoteBranch ? { remoteBranch } : {}) },
);
export const getProjectStats = (slug: string) =>
  api<{ stats: ProjectStats }>(`/api/projects/${slug}/stats`);
export const checkProjectPorts = (slug: string) =>
  api<{ checks: PortHealth[] }>(`/api/projects/${slug}/ports/check`);
export const listProjectFiles = (slug: string, path?: string) =>
  api<FileListing>(`/api/projects/${slug}/files${path ? `?path=${encodeURIComponent(path)}` : ''}`);
export const getProjectFile = (slug: string, path: string) =>
  api<FilePreview>(`/api/projects/${slug}/file?path=${encodeURIComponent(path)}`);
/** Fetch a workspace file's raw bytes (image preview / per-file download). */
export async function fetchProjectFileRaw(slug: string, path: string, download = false): Promise<Blob> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(
    `/api/projects/${encodeURIComponent(slug)}/file/raw?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`,
    { headers }
  );
  if (!res.ok) {
    let msg = `Request failed (HTTP ${res.status})`;
    try {
      const d = await res.json();
      if (d?.error) msg = d.error;
    } catch { /* non-JSON */ }
    throw new Error(msg);
  }
  return res.blob();
}
export const deleteProjectFile = (slug: string, path: string) =>
  api<{ ok: boolean; type: FileEntry['type'] }>(
    `/api/projects/${slug}/file?path=${encodeURIComponent(path)}`,
    { method: 'DELETE' }
  );
export const saveProjectFile = (slug: string, path: string, content: string) =>
  api<{ ok: boolean; path: string; bytes: number }>(
    `/api/projects/${slug}/file?path=${encodeURIComponent(path)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
      signal: AbortSignal.timeout(30000),
    }
  );
export const renameProjectPath = (slug: string, from: string, to: string) =>
  api<{ ok: boolean }>(`/api/projects/${slug}/file/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to }),
  });
export const getProjectScripts = (slug: string) =>
  api<{ scripts: Record<string, string> }>(`/api/projects/${slug}/scripts`);
export const runProjectScript = (slug: string, script: string) =>
  api<ScriptRunResult>(`/api/projects/${slug}/scripts/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script }),
  });
export interface SubdirInfo {
  subdir: string;
  hostPath: string;
  containerPath: string;
}
export const getProjectSubdir = (slug: string) =>
  api<SubdirInfo>(`/api/projects/${slug}/subdir`);

export function wsUrl(path: string): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const token = getAuthToken();
  const sep = path.includes('?') ? '&' : '?';
  const tokenParam = token ? `${sep}token=${encodeURIComponent(token)}` : '';
  return `${proto}://${location.host}${path}${tokenParam}`;
}

// ── User management ──────────────────────────────────────────

export type UserRole = 'admin' | 'editor' | 'viewer';

/** Editable profile fields — stored on the user record (users.json). */
export interface UserProfile {
  displayName?: string;
  email?: string;
  bio?: string;
  /** Avatar image type stored on disk (data/avatars/<userId>.<ext>). */
  avatarExt?: 'png' | 'jpg' | 'webp';
  /** Privacy toggle: when explicitly false the email is withheld from the
   *  public read route (other members' profile pages). Undefined = visible. */
  emailVisible?: boolean;
}

/** Enriched profile read — identity fields plus the editable profile. */
export interface UserProfileRead {
  id: string;
  username: string;
  role: UserRole;
  createdAt: string;
  profile: UserProfile;
}

export interface TeamUser {
  id: string;
  username: string;
  role: UserRole;
  permissions?: UserPermissions;
  createdAt: string;
  passwordChangedAt?: string;
  profile?: UserProfile;
}

export interface UserPermissions {
  projectWrite: boolean;
  projectTeam: boolean;
}

export interface TeamMembership {
  slug: string;
  name: string;
  role: string;
  isOwner: boolean;
}

export interface TeamUserWithMemberships extends TeamUser {
  memberships: TeamMembership[];
}

export const listUsers = () => api<TeamUser[]>('/api/users');

export const getTeamMemberships = () =>
  api<{ users: TeamUserWithMemberships[] }>('/api/users/with-memberships');

export const createUser = (username: string, password: string, role: UserRole = 'editor') =>
  api<{ id: string; username: string; role: UserRole }>('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, role }),
  });

export const updateUserRole = (userId: string, role: UserRole, accountPassword?: string) =>
  api<{ ok: boolean }>(`/api/users/${userId}/role`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    // skipAuthRedirect so a wrong sudo password surfaces inline in the
    // ReAuthModal instead of triggering the global session-expiry handler.
    body: JSON.stringify({ role, accountPassword }),
    skipAuthRedirect: true,
  });

export const updateUserPermissions = (userId: string, permissions: UserPermissions, accountPassword: string) =>
  api<{ ok: boolean }>(`/api/users/${userId}/permissions`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ permissions, accountPassword }),
    skipAuthRedirect: true,
  });

export const resetUserPassword = (userId: string, newPassword: string, accountPassword: string) =>
  api<{ ok: boolean }>(`/api/users/${userId}/password`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword, accountPassword }),
    skipAuthRedirect: true,
  });

export const deleteUser = (userId: string) =>
  api<{ ok: boolean }>(`/api/users/${userId}`, { method: 'DELETE' });

// ── User profile & avatar ─────────────────────────────────────

/** Public profile of any user (any authenticated role may read). */
export const getUserProfile = (userId: string) =>
  api<UserProfileRead>(`/api/users/${userId}/profile`);

/** Own editable profile. */
export const getMyProfile = () =>
  api<UserProfileRead>('/api/users/me/profile');

export const updateMyProfile = (patch: {
  displayName?: string | null;
  email?: string | null;
  bio?: string | null;
  emailVisible?: boolean | null;
}) =>
  api<{ id: string; username: string; profile: UserProfile }>('/api/users/me/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });

export const uploadAvatar = (file: Blob) => {
  const fd = new FormData();
  fd.append('avatar', file, file instanceof File ? file.name : 'avatar');
  return api<{ avatarUrl: string }>('/api/users/me/avatar', { method: 'POST', body: fd });
};

export const deleteMyAvatar = () =>
  api<{ ok: boolean }>('/api/users/me/avatar', { method: 'DELETE' });

/**
 * Avatar image URL for a user, or null when they have no stored image.
 * The image itself is served by GET /api/users/:userId/avatar.
 */
export const avatarUrl = (userId: string, avatarExt?: 'png' | 'jpg' | 'webp' | null): string | null =>
  avatarExt ? `/api/users/${userId}/avatar` : null;

// ── Project membership ──────────────────────────────────────

export interface ProjectMember {
  userId: string;
  username: string;
  role: 'admin' | 'editor' | 'viewer';
  addedAt: string;
  displayName?: string;
  avatarExt?: 'png' | 'jpg' | 'webp';
}

export const listProjectMembers = (slug: string) =>
  api<{ members: ProjectMember[] }>(`/api/projects/${slug}/members`);

export const addProjectMember = (slug: string, userId: string, role: 'admin' | 'editor' | 'viewer' = 'viewer') =>
  api<{ member: ProjectMember }>(`/api/projects/${slug}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, role }),
  });

export const removeProjectMember = (slug: string, userId: string) =>
  api<{ ok: boolean }>(`/api/projects/${slug}/members/${userId}`, { method: 'DELETE' });

export const transferOwner = (slug: string, userId: string, accountPassword?: string) =>
  api<{ ok: boolean; ownerId: string }>(`/api/projects/${slug}/transfer-owner`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // skipAuthRedirect so a wrong sudo password surfaces inline in the
    // ReAuthModal instead of triggering the global session-expiry handler.
    body: JSON.stringify({ userId, accountPassword }),
    skipAuthRedirect: true,
  });

// ── Notifications / Webhooks (admin) ─────────────────────────

export const WEBHOOK_EVENTS = [
  'crash',
  'created',
  'started',
  'stopped',
  'recreated',
  'deleted',
  'snapshot-saved',
  'update-started',
  'update-ok',
  'update-failed',
  'update-rolled-back',
  'update-rollback-failed',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface Webhook {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookInput {
  name?: string;
  url?: string;
  events?: WebhookEvent[];
  enabled?: boolean;
  /** '' clears the signing secret; omitted = unchanged. */
  secret?: string;
}

export const listWebhooks = () => api<{ webhooks: Webhook[] }>('/api/webhooks');

export const createWebhook = (body: WebhookInput) =>
  api<{ webhook: Webhook }>('/api/webhooks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const updateWebhook = (id: string, body: WebhookInput) =>
  api<{ webhook: Webhook }>(`/api/webhooks/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const deleteWebhook = (id: string) =>
  api<{ ok: boolean }>(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const testWebhook = (body: { id?: string; url?: string }) =>
  api<{ ok: boolean; status?: number; error?: string }>(`/api/webhooks/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

// ── Trash Bin (./.archive) ─────────────────────────────────────
/** One archived (deleted-project) workspace in the trash. */
export interface ArchivedProject {
  /** Raw `.archive/<entry>` folder name, e.g. `m1abc2def-my-proj`. */
  entry: string;
  /** Slug derived from the entry name (best-effort). */
  slug: string;
  /** Display name (falls back to slug). */
  name: string;
  /** ISO date the workspace was archived, or null for legacy/non-canonical. */
  date: string | null;
  sizeBytes: number;
  truncated?: boolean;
}

export const listArchive = (fresh = false) =>
  api<{ archives: ArchivedProject[] }>(`/api/archive${fresh ? '?fresh=1' : ''}`);

export const restoreArchive = (
  entry: string,
  body: { name?: string; description?: string; ports?: number[] },
) =>
  api<{ project: Project }>(`/api/archive/${encodeURIComponent(entry)}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const deleteArchive = (entry: string) =>
  api<{ ok: boolean }>(`/api/archive/${encodeURIComponent(entry)}`, { method: 'DELETE' });

export const emptyTrash = () =>
  api<{ emptied: number; failed: string[] }>('/api/archive/empty', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

// ── Team chat (live team messaging) ────────────────────────────
export type ChatChannelKind = 'channel' | 'project' | 'direct';

export interface ChatChannelMember {
  userId: string;
  role: string;
  username: string;
  displayName?: string;
  avatarExt?: 'png' | 'jpg' | 'webp' | null;
}

export interface ChatAttachment {
  id: string;
  name: string;
  kind: 'image' | 'file';
  size: number;
}

export interface TeamChatMessage {
  id: string;
  userId: string;
  username: string;
  text: string;
  replyTo?: string;
  mentions?: string[];
  attachments?: ChatAttachment[];
  pinned?: boolean;
  reactions?: Record<string, string[]>;
  createdAt: string;
  editedAt?: string;
  status?: 'sent' | 'delivered' | 'read';
}

export interface ChatChannel {
  id: string;
  kind: ChatChannelKind;
  name?: string;
  projectSlug?: string;
  members: ChatChannelMember[];
  createdBy?: string;
  createdAt: string;
  lastMessageAt?: string;
  /** Preview of the newest message (rail subtitle) — from the channels list. */
  lastMessage?: {
    text: string;
    timestamp: string;
    /**
     * Additive attachment summary: an attachment-only message has empty text,
     * so the rail needs the kinds. `name` may be absent on legacy rows.
     */
    attachments?: { id: string; name?: string; kind: string }[];
  } | null;
  unread?: number;
  firstUnreadId?: string;
  /** Send permission for manual channels: 'everyone' (default) or 'admins'. */
  canSend?: 'everyone' | 'admins';
  /** Whether the current user may send messages (server-resolved). */
  maySend?: boolean;
  /** Primary pinned message id selected by an admin (null when cleared). */
  pinnedMessageId?: string | null;
}

/** All channels the user can see, with unread counts. */
export const listChatChannels = () => api<{ channels: ChatChannel[] }>('/api/chat-team/channels');

/** Create a team-wide manual channel (editor+). */
export const createChatChannel = (name: string, canSend?: 'everyone' | 'admins') =>
  api<{ channel: ChatChannel }>('/api/chat-team/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, canSend }),
  });

/** Update a manual channel's send permission (creator/admin only). */
export const updateChatChannelSettings = (channelId: string, canSend: 'everyone' | 'admins') =>
  api<{ channel: ChatChannel }>(`/api/chat-team/channels/${encodeURIComponent(channelId)}/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ canSend }),
  });

/** Open (or already-existing) direct 1:1 conversation. */
export const openDirectChat = (withUserId: string) =>
  api<{ channel: ChatChannel }>('/api/chat-team/direct', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ with: withUserId }),
  });

export const getChatChannel = (channelId: string) =>
  api<{ channel: ChatChannel }>(`/api/chat-team/channels/${encodeURIComponent(channelId)}`);

export const deleteChatChannel = (channelId: string) =>
  api<{ ok: boolean }>(`/api/chat-team/channels/${encodeURIComponent(channelId)}`, { method: 'DELETE' });

export const getChatMessages = (channelId: string, opts?: { limit?: number; before?: string }) => {
  const q = new URLSearchParams();
  if (opts?.limit) q.set('limit', String(opts.limit));
  if (opts?.before) q.set('before', opts.before);
  const qs = q.toString();
  return api<{ messages: TeamChatMessage[] }>(
    `/api/chat-team/channels/${encodeURIComponent(channelId)}/messages${qs ? `?${qs}` : ''}`
  );
};

export const searchChatMessages = (channelId: string, query: string) =>
  api<{ messages: TeamChatMessage[] }>(
    `/api/chat-team/channels/${encodeURIComponent(channelId)}/search?q=${encodeURIComponent(query)}`
  );

export interface GlobalChatSearchResult {
  channelId: string;
  channelKind: ChatChannelKind;
  channelName: string;
  messages: TeamChatMessage[];
}
export interface GlobalChatSearchResponse {
  query: string;
  results: GlobalChatSearchResult[];
}
export const searchAllChatMessages = (query: string, opts?: { perChannel?: number; total?: number }) =>
  api<GlobalChatSearchResponse>(
    `/api/chat-team/search?q=${encodeURIComponent(query)}&perChannel=${opts?.perChannel ?? 10}&total=${opts?.total ?? 50}`
  );

export const sendChatMessage = (channelId: string, body: { text: string; replyTo?: string; attachments?: { id: string; name: string }[] }) =>
  api<{ message: TeamChatMessage }>('/api/chat-team/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId, ...body }),
  });

export const pinChatMessage = (channelId: string, msgId: string, pinned: boolean) =>
  api<{ message: TeamChatMessage }>(
    `/api/chat-team/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(msgId)}/pin`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned }),
    }
  );

export const editChatMessage = (channelId: string, msgId: string, text: string) =>
  api<{ message: TeamChatMessage }>(
    `/api/chat-team/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }
  );

export const deleteChatMessage = (channelId: string, msgId: string) =>
  api<{ ok: boolean }>(
    `/api/chat-team/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'DELETE' }
  );

export const toggleChatReaction = (channelId: string, msgId: string, emoji: string) =>
  api<{ message: TeamChatMessage }>(
    `/api/chat-team/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(msgId)}/reactions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji }),
    }
  );

export const markChatRead = (channelId: string, msgId: string) =>
  api<{ ok: boolean }>(`/api/chat-team/channels/${encodeURIComponent(channelId)}/read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgId }),
  });

/** Upload a message attachment (returns id/kind/size to attach by reference). */
export const uploadChatAttachment = (channelId: string, file: Blob) => {
  const fd = new FormData();
  fd.append('channelId', channelId);
  fd.append('file', file, file instanceof File ? file.name : 'file');
  return api<{ attachment: ChatAttachment }>('/api/chat-team/upload', { method: 'POST', body: fd });
};

/** Authenticated attachment URL (raw bytes; a token is never in the URL). */
export const chatAttachmentUrl = (attachmentId: string): string => `/api/chat-team/uploads/${attachmentId}`;

const _chatBlob = new Map<string, { promise: Promise<string>; count: number }>();
/**
 * Fetch an authenticated attachment and return a cached object URL.
 * The uploads route sits behind authMiddleware, so `<img>` cannot load it
 * directly — the token must ride the fetch header. Blob URLs are cached per
 * attachment id so repeated renders don't re-download.
 */
export function chatAttachmentObjectUrl(attachmentId: string): Promise<string> {
  const entry = _chatBlob.get(attachmentId);
  if (entry) {
    entry.count++;
    return entry.promise;
  }
  const p = fetch(chatAttachmentUrl(attachmentId), {
    headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
  })
    .then((r) => {
      if (!r.ok) throw new Error('Failed to load attachment');
      return r.blob();
    })
    .then((blob) => URL.createObjectURL(blob));
  _chatBlob.set(attachmentId, { promise: p, count: 1 });
  p.catch(() => _chatBlob.delete(attachmentId));
  return p;
}

/**
 * Decrements the reference count for a cached attachment URL and revokes it if it reaches zero.
 */
export function revokeChatAttachmentObjectUrl(attachmentId: string) {
  const entry = _chatBlob.get(attachmentId);
  if (!entry) return;
  entry.count--;
  if (entry.count <= 0) {
    entry.promise.then((url) => URL.revokeObjectURL(url)).catch(() => {});
    _chatBlob.delete(attachmentId);
  }
}

const chatAttachmentTextCache = new Map<string, Promise<string>>();
/**
 * Fetch an authenticated attachment's raw text (code/text previews).
 * Cached per attachment id so a folded/unfolded preview never re-downloads;
 * the eviction caps the cache at 20 so a busy channel can't leak memory.
 */
export function chatAttachmentText(attachmentId: string): Promise<string> {
  const hit = chatAttachmentTextCache.get(attachmentId);
  if (hit) {
    // True LRU: touching an entry re-inserts it at the tail so the oldest
    // (least recently used) entry is the one evicted when the cap is hit.
    chatAttachmentTextCache.delete(attachmentId);
    chatAttachmentTextCache.set(attachmentId, hit);
    return hit;
  }
  const p = fetch(chatAttachmentUrl(attachmentId), {
    headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
  }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  });
  if (chatAttachmentTextCache.size >= 20) {
    const first = chatAttachmentTextCache.keys().next().value;
    if (first) chatAttachmentTextCache.delete(first);
  }
  chatAttachmentTextCache.set(attachmentId, p);
  p.catch(() => chatAttachmentTextCache.delete(attachmentId));
  return p;
}

/** Current online team-chat users (labels only). */
export interface ChatPresenceUser {
  userId: string;
  username: string;
  displayName?: string;
}
export const getChatTeamPresence = () => api<{ users: ChatPresenceUser[] }>('/api/chat-team/presence');
