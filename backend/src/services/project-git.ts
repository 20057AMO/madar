import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { canonicalProjectSlug } from './project-slug-core';
import { resolveContainedPath } from './workspace-paths-core';
import { getGitCredentialForRemote, type GitRemoteCredential } from './git-credentials';

const MAX_REPOSITORIES = 20;
const MAX_SCANNED_DIRECTORIES = 300;
const MAX_DIFF_BYTES = 48 * 1024;
const MAX_STATUS_BYTES = 256 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;
const REMOTE_TIMEOUT_MS = 120_000;
const SKIP_DIRECTORIES = new Set([
  '.archive', '.git', '.next', '.venv', 'build', 'dist', 'node_modules', 'target', 'vendor',
]);
const GIT_CONFIG_ARGS = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'protocol.allow=never',
  '-c', 'protocol.https.allow=always',
  '-c', 'protocol.ssh.allow=always',
];

export interface ProjectGitChange {
  path: string;
  originalPath?: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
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

export class ProjectGitError extends Error {
  readonly statusCode: number;
  readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'ProjectGitError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export function commandEnvironment(
  credential?: GitRemoteCredential,
  remoteUrl?: string,
): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') && key !== 'GIT_SSH_AUTH_SOCK') delete env[key];
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  if (credential && remoteUrl) {
    let remote: URL | undefined;
    try { remote = new URL(remoteUrl); } catch { /* Invalid remotes do not receive credentials. */ }
    if (
      remote?.protocol === 'https:'
      && !remote.username
      && !remote.password
      && !/[\r\n\0:]/.test(credential.username)
      && !/[\r\n\0]/.test(credential.password)
    ) {
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = `http.https://${remote.host.toLowerCase()}/.extraHeader`;
      env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`;
    }
  }
  return env;
}

export function gitArgs(args: string[]): string[] {
  return [...GIT_CONFIG_ARGS, ...args];
}

export function projectGitFetchConfigArgs(remoteName: string): string[] {
  return [
    'config', '--replace-all',
    `remote.${remoteName}.fetch`,
    `+refs/heads/*:refs/remotes/${remoteName}/*`,
  ];
}

export function projectGitFetchArgs(remoteName: string): string[] {
  return [
    '-c', 'core.sshCommand=ssh -F /dev/null',
    '-c', 'credential.helper=',
    'fetch', '--prune', '--no-recurse-submodules', '--',
    remoteName,
    `+refs/heads/*:refs/remotes/${remoteName}/*`,
  ];
}

function runGit(
  cwd: string,
  args: string[],
  options: { maxBytes?: number; timeoutMs?: number; credential?: GitRemoteCredential; remoteUrl?: string } = {},
): Promise<GitResult> {
  const maxBytes = options.maxBytes ?? 16 * 1024;
  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const proc = spawn('git', gitArgs(args), {
      cwd,
      env: commandEnvironment(options.credential, options.remoteUrl),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, timeoutMs);

    const collect = (target: 'stdout' | 'stderr', chunk: Buffer) => {
      const current = target === 'stdout' ? stdoutBytes : stderrBytes;
      const available = Math.max(0, maxBytes - current);
      const accepted = chunk.subarray(0, available);
      if (accepted.length < chunk.length) truncated = true;
      if (target === 'stdout') {
        stdout += accepted.toString('utf8');
        stdoutBytes += accepted.length;
      } else {
        stderr += accepted.toString('utf8');
        stderrBytes += accepted.length;
      }
    };

    proc.stdout.on('data', (chunk: Buffer) => collect('stdout', chunk));
    proc.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
    proc.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ProjectGitError(503, 'Git could not be started', 'GIT_START_FAILED'));
    });
    proc.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, truncated });
    });
  });
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}

function safeRealpath(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') return null;
    throw err;
  }
}

function repositoryMarker(dir: string): boolean {
  try {
    const stat = fs.lstatSync(path.join(dir, '.git'));
    return !stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function parseChanges(raw: string): ProjectGitChange[] {
  const fields = raw.split('\0');
  const changes: ProjectGitChange[] = [];
  for (let i = 0; i < fields.length; i++) {
    const row = fields[i];
    if (!row || row.length < 4) continue;
    const indexStatus = row[0];
    const worktreeStatus = row[1];
    const status = row.slice(0, 2).trim() || '??';
    const name = row.slice(3);
    const originalPath = /[RC]/.test(row.slice(0, 2)) ? fields[i + 1] : undefined;
    changes.push({
      path: name,
      ...(originalPath ? { originalPath } : {}),
      status,
      staged: indexStatus !== ' ' && indexStatus !== '?',
      unstaged: worktreeStatus !== ' ' || status === '??',
    });
    if (originalPath !== undefined) i++;
  }
  return changes;
}

function positiveCount(raw: string): number {
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

async function gitOutput(cwd: string, args: string[]): Promise<string | null> {
  const result = await runGit(cwd, args);
  if (result.code !== 0 || result.timedOut) return null;
  return result.stdout.trim();
}

async function repositoryStatus(root: string, repoPath: string, dir: string): Promise<ProjectGitRepository | null> {
  const top = await gitOutput(dir, ['rev-parse', '--show-toplevel']);
  const gitDir = await gitOutput(dir, ['rev-parse', '--absolute-git-dir']);
  if (!top || !gitDir || !inside(root, gitDir)) return null;

  const realTop = safeRealpath(top);
  const realDir = safeRealpath(dir);
  if (!realTop || !realDir || realTop !== realDir || !inside(root, realTop)) return null;

  const branchName = await gitOutput(dir, ['branch', '--show-current']);
  const branch = branchName || null;
  const remoteName = branch
    ? await gitOutput(dir, ['config', '--get', `branch.${branch}.remote`])
    : null;
  const mergeRef = branch
    ? await gitOutput(dir, ['config', '--get', `branch.${branch}.merge`])
    : null;
  const upstream = remoteName && mergeRef?.startsWith('refs/heads/')
    ? `${remoteName}/${mergeRef.slice('refs/heads/'.length)}`
    : null;

  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const counts = await gitOutput(dir, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
    const match = counts?.match(/^(\d+)\s+(\d+)$/);
    if (match) {
      ahead = positiveCount(match[1]);
      behind = positiveCount(match[2]);
    }
  }

  const status = await runGit(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    maxBytes: MAX_STATUS_BYTES,
  });
  if (status.code !== 0 || status.timedOut || status.truncated) {
    if (status.truncated) throw new ProjectGitError(413, 'Too many changed files to display safely');
    throw new ProjectGitError(500, 'Unable to read Git status for this repository');
  }

  const branchList = await runGit(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  if (branchList.code !== 0 || branchList.timedOut) {
    throw new ProjectGitError(500, 'Unable to read Git branches for this repository');
  }
  const branches = branchList.stdout.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  const remoteBranchList = await runGit(dir, ['for-each-ref', '--format=%(refname:short) %(symref)', 'refs/remotes']);
  if (remoteBranchList.code !== 0 || remoteBranchList.timedOut) {
    throw new ProjectGitError(500, 'Unable to read remote branches for this repository');
  }
  const remoteBranches = remoteBranchList.stdout.split(/\r?\n/)
    .map((row) => row.trim().split(/\s+/, 2))
    .filter(([name, symbolic]) => Boolean(name) && !symbolic)
    .map(([name]) => name);

  const hasHead = (await runGit(dir, ['rev-parse', '--verify', 'HEAD'])).code === 0;
  const diffArgs = hasHead
    ? ['diff', '--no-ext-diff', '--no-textconv', '--unified=2', 'HEAD', '--']
    : ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--unified=2', '--'];
  const diff = await runGit(dir, diffArgs, { maxBytes: MAX_DIFF_BYTES });
  if ((diff.code !== 0 && diff.code !== 1) || diff.timedOut) {
    throw new ProjectGitError(500, 'Unable to read Git changes for this repository');
  }

  return {
    path: repoPath,
    branch,
    branches,
    remoteBranches,
    upstream,
    ahead,
    behind,
    changes: parseChanges(status.stdout),
    diff: diff.stdout,
    diffTruncated: diff.truncated || diff.timedOut,
  };
}

function resolveProjectRepository(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
): { projectRoot: string; repoPath: string; dir: string } {
  const slug = canonicalProjectSlug(rawSlug);
  if (!slug) throw new ProjectGitError(400, 'Invalid project slug');
  if (typeof rawRepoPath !== 'string' || rawRepoPath.length > 512 || rawRepoPath.includes('\0')) {
    throw new ProjectGitError(400, 'Invalid repository path');
  }

  const projectRoot = resolveContainedPath(workspacesRoot, slug, '', { mustExist: true });
  const repoPath = rawRepoPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const dir = resolveContainedPath(workspacesRoot, slug, repoPath, { mustExist: true });
  if (!repositoryMarker(dir)) throw new ProjectGitError(404, 'Git repository not found');
  return { projectRoot, repoPath, dir };
}

function assertGitSuccess(result: GitResult, operation: string): void {
  if (result.timedOut) throw new ProjectGitError(504, `Git ${operation} timed out`);
  if (result.code !== 0) throw new ProjectGitError(409, `Git ${operation} failed. Check the repository state and configuration.`);
}

function safePathspecs(paths: string[]): string[] {
  return paths.map((value) => `:(literal)${value}`);
}

async function selectedChanges(
  projectRoot: string,
  repoPath: string,
  dir: string,
  rawPaths: unknown,
  field: 'staged' | 'unstaged',
): Promise<ProjectGitChange[]> {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0 || rawPaths.length > 100) {
    throw new ProjectGitError(400, 'Select between 1 and 100 changed files');
  }
  if (rawPaths.some((value) => typeof value !== 'string' || value.length > 4096 || value.includes('\0'))) {
    throw new ProjectGitError(400, 'Invalid Git file path');
  }
  const paths = [...new Set(rawPaths as string[])];
  if (paths.length !== rawPaths.length) throw new ProjectGitError(400, 'Duplicate Git file paths are not allowed');

  const status = await repositoryStatus(projectRoot, repoPath, dir);
  const changes = status?.changes ?? [];
  return paths.map((value) => {
    const change = changes.find((entry) => entry.path === value && entry[field]);
    if (!change) throw new ProjectGitError(409, 'Git status changed. Refresh and select the files again.');
    return change;
  });
}

function changePathspecs(changes: ProjectGitChange[]): string[] {
  return [...new Set(changes.flatMap((change) => [change.path, ...(change.originalPath ? [change.originalPath] : [])]))];
}

async function withGitHooksDisabled<T>(
  dir: string,
  args: string[],
  options: { maxBytes?: number; timeoutMs?: number; credential?: GitRemoteCredential; remoteUrl?: string } = {},
): Promise<GitResult> {
  const hooksPath = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-git-hooks-'));
  try {
    const filters = await runGit(dir, [
      'config', '--local', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$',
    ]);
    if (filters.code !== 0 && filters.code !== 1) {
      throw new ProjectGitError(500, 'Unable to inspect Git filters');
    }
    const filterArgs = filters.stdout.split(/\r?\n/).map((key) => key.trim()).filter(Boolean)
      .filter((key) => /^filter\.[A-Za-z0-9._-]+\.(clean|smudge|process)$/.test(key))
      .flatMap((key) => ['-c', `${key}=`]);
    return await runGit(dir, [
      '-c', `core.hooksPath=${hooksPath}`,
      '-c', 'submodule.recurse=false',
      ...filterArgs,
      ...args,
    ], options);
  } finally {
    fs.rmSync(hooksPath, { recursive: true, force: true });
  }
}

function findRepositoryDirectories(
  workspacesRoot: string,
  slug: string,
  projectRoot: string,
): Array<{ path: string; dir: string }> {
  const found: Array<{ path: string; dir: string }> = [];
  const queue: Array<{ dir: string; relative: string; depth: number }> = [{ dir: projectRoot, relative: '', depth: 0 }];
  let scanned = 0;

  while (queue.length && found.length < MAX_REPOSITORIES && scanned < MAX_SCANNED_DIRECTORIES) {
    const current = queue.shift()!;
    scanned++;
    if (repositoryMarker(current.dir)) {
      found.push({ path: current.relative, dir: current.dir });
      continue;
    }
    if (current.depth >= 3) continue;

    const entries = fs.readdirSync(current.dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRECTORIES.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (scanned + queue.length >= MAX_SCANNED_DIRECTORIES) break;
      const relative = current.relative ? `${current.relative}/${entry.name}` : entry.name;
      const contained = resolveContainedPath(workspacesRoot, slug, relative, { mustExist: true });
      const stat = fs.lstatSync(contained);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      queue.push({ dir: contained, relative, depth: current.depth + 1 });
    }
  }

  return found;
}

export async function listProjectGitRepositories(
  workspacesRoot: string,
  rawSlug: unknown,
): Promise<ProjectGitRepository[]> {
  const slug = canonicalProjectSlug(rawSlug);
  if (!slug) throw new ProjectGitError(400, 'Invalid project slug');
  const projectRoot = resolveContainedPath(workspacesRoot, slug, '', { mustExist: true });
  return Promise.all(
    findRepositoryDirectories(workspacesRoot, slug, projectRoot).map(({ path: repoPath, dir }) =>
      repositoryStatus(projectRoot, repoPath, dir),
    ),
  ).then((rows) => rows.filter((row): row is ProjectGitRepository => row !== null));
}

export function isAllowedGitRemote(url: string): boolean {
  const value = url.trim();
  if (!value || value.startsWith('-') || /[\s\0]/.test(value)) return false;
  let host: string;
  if (/^(https|ssh):\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      const username = decodeURIComponent(parsed.username);
      if (!((parsed.protocol === 'https:' || parsed.protocol === 'ssh:')
        && Boolean(parsed.hostname)
        && parsed.pathname.length > 1
        && !parsed.hostname.startsWith('-')
        && (parsed.protocol !== 'https:' || (!parsed.username && !parsed.password))
        && !parsed.password
        && (!username || /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(username)))) return false;
      host = parsed.hostname;
    } catch {
      return false;
    }
  } else {
    const scp = value.match(/^([A-Za-z0-9._][A-Za-z0-9._-]*)@([A-Za-z0-9][A-Za-z0-9.-]*):([^\s:][^\s]*)$/);
    if (!scp) return false;
    host = scp[2];
  }
  const hostname = host.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  const mapped = hostname.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  let normalized = hostname.replace(/^::ffff:/, '');
  if (mapped) {
    const hi = parseInt(mapped[1], 16);
    const lo = parseInt(mapped[2], 16);
    normalized = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return !(
    normalized === 'metadata.goog' ||
    normalized === 'metadata.google.internal' ||
    normalized === '100.100.100.200' ||
    normalized.startsWith('169.254.') ||
    normalized.startsWith('fe80:')
  );
}

export const isAllowedGitPushRemote = isAllowedGitRemote;

async function validatedRemoteUrl(dir: string, remoteName: string, push: boolean, action: string): Promise<string> {
  const result = await runGit(dir, ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', remoteName]);
  const urls = result.stdout.split(/\r?\n/).map((url) => url.trim()).filter(Boolean);
  if (result.code !== 0 || urls.length !== 1 || !isAllowedGitRemote(urls[0])) {
    throw new ProjectGitError(400, `${action} supports one HTTPS or SSH remote only`, 'GIT_REMOTE_UNSUPPORTED');
  }
  return urls[0];
}

export async function pushProjectGit(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  userId?: string,
): Promise<{ branch: string; upstream: string; output: string }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  const status = await repositoryStatus(projectRoot, repoPath, dir);
  if (!status || !status.branch) throw new ProjectGitError(409, 'This repository has no current branch to push');
  if (!status.upstream) throw new ProjectGitError(409, 'Configure an upstream branch before pushing');
  if (status.behind > 0) throw new ProjectGitError(409, 'Pull the upstream changes before pushing');
  if (status.ahead === 0) throw new ProjectGitError(409, 'There are no committed changes to push');

  const branch = status.branch;
  const remoteName = await gitOutput(dir, ['config', '--get', `branch.${branch}.remote`]);
  const branchMerge = await gitOutput(dir, ['config', '--get', `branch.${branch}.merge`]);
  const mergeRef = branchMerge || '';
  if (!remoteName || !/^[A-Za-z0-9._-]+$/.test(remoteName) || !mergeRef.startsWith('refs/heads/') || mergeRef.includes('..')) {
    throw new ProjectGitError(400, 'The upstream branch configuration is invalid');
  }
  const refCheck = await runGit(dir, ['check-ref-format', mergeRef]);
  if (refCheck.code !== 0) throw new ProjectGitError(400, 'The upstream branch configuration is invalid');

  const remoteUrl = await validatedRemoteUrl(dir, remoteName, true, 'Push');
  const credential = await getGitCredentialForRemote(userId, remoteUrl);

  const pushed = await runGit(dir, [
    '-c', 'core.sshCommand=ssh -F /dev/null',
    '-c', 'push.recurseSubmodules=no',
    '-c', 'credential.helper=',
    'push', '--no-verify', '--porcelain', '--', remoteName, `HEAD:${mergeRef}`,
  ], { maxBytes: 16 * 1024, timeoutMs: REMOTE_TIMEOUT_MS, credential, remoteUrl });
  if (pushed.timedOut) throw new ProjectGitError(504, 'Git push timed out', 'GIT_TIMEOUT');
  if (pushed.code !== 0) {
    throw new ProjectGitError(502, 'Git push failed. Check the saved credentials and remote access.', 'GIT_REMOTE_OPERATION_FAILED');
  }

  return {
    branch,
    upstream: status.upstream,
    output: pushed.stdout.slice(0, 4000),
  };
}

export async function stageProjectGitFiles(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  rawPaths: unknown,
): Promise<{ paths: string[] }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  const changes = await selectedChanges(projectRoot, repoPath, dir, rawPaths, 'unstaged');
  const result = await withGitHooksDisabled(dir, ['add', '--', ...safePathspecs(changePathspecs(changes))]);
  assertGitSuccess(result, 'stage');
  return { paths: changes.map((change) => change.path) };
}

export async function unstageProjectGitFiles(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  rawPaths: unknown,
): Promise<{ paths: string[] }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  const changes = await selectedChanges(projectRoot, repoPath, dir, rawPaths, 'staged');
  const paths = changePathspecs(changes);
  const head = await runGit(dir, ['rev-parse', '--verify', 'HEAD']);
  const args = head.code === 0
    ? ['restore', '--staged', '--', ...safePathspecs(paths)]
    : ['rm', '--cached', '--ignore-unmatch', '--', ...safePathspecs(paths)];
  const result = await withGitHooksDisabled(dir, args);
  assertGitSuccess(result, 'unstage');
  return { paths: changes.map((change) => change.path) };
}

export async function commitProjectGit(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  rawMessage: unknown,
  rawAuthorName: unknown,
  rawAuthorEmail: unknown,
): Promise<{ branch: string | null; commit: string }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  if (typeof rawMessage !== 'string' || !rawMessage.trim() || rawMessage.length > 5000 || /[\0-\x1F\x7F]/.test(rawMessage)) {
    throw new ProjectGitError(400, 'Commit message is required and must be at most 5000 characters');
  }
  const authorName = typeof rawAuthorName === 'string' ? rawAuthorName.trim() : '';
  const authorEmail = typeof rawAuthorEmail === 'string' ? rawAuthorEmail.trim() : '';
  if ((authorName || authorEmail) && (
    !authorName || authorName.length > 200 || /[\r\n\0]/.test(authorName)
    || !/^[^\s@]+@[^\s@]+$/.test(authorEmail) || authorEmail.length > 320
  )) {
    throw new ProjectGitError(400, 'Enter a valid Git author name and email');
  }

  const status = await repositoryStatus(projectRoot, repoPath, dir);
  if (!status || !status.changes.some((change) => change.staged)) {
    throw new ProjectGitError(409, 'Stage at least one file before committing');
  }
  const identity = authorName
    ? ['-c', `user.name=${authorName}`, '-c', `user.email=${authorEmail}`]
    : [];
  const result = await withGitHooksDisabled(dir, [
    ...identity,
    'commit', '--no-verify', '-m', rawMessage.trim(),
  ], { maxBytes: 16 * 1024 });
  if (result.timedOut) throw new ProjectGitError(504, 'Git commit timed out');
  if (result.code !== 0) {
    throw new ProjectGitError(409, 'Git commit failed. Check the staged changes and configure a Git author name and email.');
  }
  const commit = await gitOutput(dir, ['rev-parse', '--short', 'HEAD']);
  if (!commit) throw new ProjectGitError(500, 'Git commit succeeded but its identifier could not be read');
  return { branch: status.branch, commit };
}

export async function pullProjectGit(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  userId?: string,
): Promise<{ branch: string; upstream: string; output: string }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  const status = await repositoryStatus(projectRoot, repoPath, dir);
  if (!status?.branch || !status.upstream) {
    throw new ProjectGitError(409, 'Configure an upstream branch before pulling');
  }
  if (status.changes.length) {
    throw new ProjectGitError(409, 'Commit or discard local changes before pulling');
  }

  const remoteName = await gitOutput(dir, ['config', '--get', `branch.${status.branch}.remote`]);
  const mergeRef = await gitOutput(dir, ['config', '--get', `branch.${status.branch}.merge`]);
  if (!remoteName || !/^[A-Za-z0-9._-]+$/.test(remoteName) || !mergeRef?.startsWith('refs/heads/') || mergeRef.includes('..')) {
    throw new ProjectGitError(400, 'The upstream branch configuration is invalid');
  }
  const refCheck = await runGit(dir, ['check-ref-format', mergeRef]);
  if (refCheck.code !== 0) throw new ProjectGitError(400, 'The upstream branch configuration is invalid');

  const remoteUrl = await validatedRemoteUrl(dir, remoteName, false, 'Pull');
  const credential = await getGitCredentialForRemote(userId, remoteUrl);

  const result = await withGitHooksDisabled(dir, [
    '-c', 'core.sshCommand=ssh -F /dev/null',
    '-c', 'credential.helper=',
    'pull', '--ff-only', '--no-rebase', '--no-edit', '--',
    remoteName, mergeRef.slice('refs/heads/'.length),
  ], { maxBytes: 16 * 1024, timeoutMs: REMOTE_TIMEOUT_MS, credential, remoteUrl });
  if (result.timedOut) throw new ProjectGitError(504, 'Git pull timed out', 'GIT_TIMEOUT');
  if (result.code !== 0) {
    throw new ProjectGitError(409, 'Git pull failed. The remote may have diverged or the saved credentials need attention.', 'GIT_REMOTE_OPERATION_FAILED');
  }
  return {
    branch: status.branch,
    upstream: status.upstream,
    output: result.stdout.slice(0, 4000),
  };
}

export async function fetchProjectGit(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  userId?: string,
): Promise<{ remote: string }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  const status = await repositoryStatus(projectRoot, repoPath, dir);
  const remotesResult = await runGit(dir, ['remote']);
  const remotes = remotesResult.stdout.split(/\r?\n/).map((value) => value.trim()).filter((value) => /^[A-Za-z0-9._-]+$/.test(value));
  if (remotesResult.code !== 0 || remotes.length === 0) {
    throw new ProjectGitError(409, 'Add an HTTPS or SSH remote before fetching.', 'GIT_NO_REMOTE');
  }
  const configuredRemote = status?.branch
    ? await gitOutput(dir, ['config', '--get', `branch.${status.branch}.remote`])
    : null;
  const remoteName = configuredRemote && configuredRemote !== '.'
    ? configuredRemote
    : remotes.includes('origin')
      ? 'origin'
      : remotes.length === 1
        ? remotes[0]
        : null;
  if (!remoteName || !remotes.includes(remoteName)) {
    throw new ProjectGitError(409, 'Choose a branch with an upstream or configure a single default remote before fetching.', 'GIT_REMOTE_AMBIGUOUS');
  }
  const remoteUrl = await validatedRemoteUrl(dir, remoteName, false, 'Fetch');
  const credential = await getGitCredentialForRemote(userId, remoteUrl);
  const configResult = await runGit(dir, projectGitFetchConfigArgs(remoteName));
  if (configResult.code !== 0 || configResult.timedOut) {
    throw new ProjectGitError(500, 'Unable to configure remote branch fetching', 'GIT_REMOTE_OPERATION_FAILED');
  }
  const result = await runGit(dir, projectGitFetchArgs(remoteName), {
    maxBytes: 16 * 1024,
    timeoutMs: REMOTE_TIMEOUT_MS,
    credential,
    remoteUrl,
  });
  if (result.timedOut) throw new ProjectGitError(504, 'Git fetch timed out', 'GIT_TIMEOUT');
  if (result.code !== 0) {
    throw new ProjectGitError(502, 'Git fetch failed. Check the saved credentials and remote access.', 'GIT_REMOTE_OPERATION_FAILED');
  }
  return { remote: remoteName };
}

export async function checkoutProjectGitBranch(
  workspacesRoot: string,
  rawSlug: unknown,
  rawRepoPath: unknown,
  rawBranch: unknown,
  create: boolean,
  rawRemoteBranch?: unknown,
): Promise<{ branch: string }> {
  const { projectRoot, repoPath, dir } = resolveProjectRepository(workspacesRoot, rawSlug, rawRepoPath);
  if (typeof rawBranch !== 'string' || rawBranch.length > 255 || rawBranch.trim() !== rawBranch || !rawBranch || /[\0-\x1F\x7F]/.test(rawBranch)) {
    throw new ProjectGitError(400, 'Invalid branch name');
  }
  const refCheck = await runGit(dir, ['check-ref-format', '--branch', rawBranch]);
  if (refCheck.code !== 0) throw new ProjectGitError(400, 'Invalid branch name');

  const status = await repositoryStatus(projectRoot, repoPath, dir);
  if (status?.changes.length) throw new ProjectGitError(409, 'Commit or discard local changes before switching branches');
  if (rawRemoteBranch !== undefined) {
    if (
      typeof rawRemoteBranch !== 'string'
      || rawRemoteBranch.length > 255
      || rawRemoteBranch.trim() !== rawRemoteBranch
      || !status?.remoteBranches.includes(rawRemoteBranch)
      || rawRemoteBranch.split('/').length < 2
    ) {
      throw new ProjectGitError(404, 'Remote branch not found. Fetch the remote and try again.', 'GIT_REMOTE_BRANCH_NOT_FOUND');
    }
    const localBranch = rawRemoteBranch.slice(rawRemoteBranch.indexOf('/') + 1);
    const localRefCheck = await runGit(dir, ['check-ref-format', '--branch', localBranch]);
    if (localRefCheck.code !== 0) throw new ProjectGitError(400, 'Invalid remote branch name', 'GIT_BRANCH_INVALID');
    if (rawBranch !== localBranch) throw new ProjectGitError(400, 'Local branch name must match the selected remote branch', 'GIT_BRANCH_INVALID');
    const exists = status.branches.includes(localBranch);
    if (exists) {
      const result = await withGitHooksDisabled(dir, ['checkout', '-q', localBranch], { timeoutMs: REMOTE_TIMEOUT_MS });
      assertGitSuccess(result, 'branch switch');
    } else {
      const result = await withGitHooksDisabled(dir, ['checkout', '-q', '--track', '-b', localBranch, rawRemoteBranch], { timeoutMs: REMOTE_TIMEOUT_MS });
      assertGitSuccess(result, 'remote branch checkout');
    }
    return { branch: localBranch };
  }
  const exists = status?.branches.includes(rawBranch) ?? false;
  if (create && exists) throw new ProjectGitError(409, 'That local branch already exists');
  if (!create && !exists) throw new ProjectGitError(404, 'Local branch not found');

  const head = create ? await runGit(dir, ['rev-parse', '--verify', 'HEAD']) : null;
  const checkoutArgs = create
    ? head?.code === 0
      ? ['checkout', '-q', '-b', rawBranch]
      : ['checkout', '-q', '--orphan', rawBranch]
    : ['checkout', '-q', rawBranch];
  const result = await withGitHooksDisabled(dir, checkoutArgs, { timeoutMs: REMOTE_TIMEOUT_MS });
  assertGitSuccess(result, create ? 'branch creation' : 'branch switch');
  return { branch: rawBranch };
}
