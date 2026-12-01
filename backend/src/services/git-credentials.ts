import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { openSecretStrict, sealSecret } from './secret-box';
import { withFileLockAsync } from './write-queue';

const here = typeof __dirname !== 'undefined' ? __dirname : '.';
const DATA_DIR = process.env.WSD_DATA_DIR || path.join(here, '..', '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'git-credentials.json');
const USER_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

interface StoredCredential {
  username: string;
  password: string;
  updatedAt: string;
}

type CredentialStore = Record<string, Record<string, StoredCredential>>;

export interface GitCredentialMeta {
  host: string;
  username: string;
}

export interface GitRemoteCredential {
  username: string;
  password: string;
}

function assertUserId(userId: string): void {
  if (!USER_ID_RE.test(userId)) throw new Error('Invalid user id for Git credentials');
}

export function normalizeGitCredentialHost(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 255) {
    throw new Error('Enter a valid HTTPS Git host.');
  }
  const value = raw.trim();
  if (value.includes('/') || value.includes('@') || value.includes('?') || value.includes('#')) {
    throw new Error('Enter a host name only, without a URL path or credentials.');
  }
  let parsed: URL;
  try {
    parsed = new URL(`https://${value}`);
  } catch {
    throw new Error('Enter a valid HTTPS Git host.');
  }
  if (
    parsed.username
    || parsed.password
    || parsed.pathname !== '/'
    || parsed.search
    || parsed.hash
    || !parsed.hostname
    || !/^[a-z0-9.-]+$/i.test(parsed.hostname)
  ) {
    throw new Error('Enter a host name only, without a URL path or credentials.');
  }
  return parsed.host.toLowerCase();
}

function readStore(): CredentialStore {
  let raw: string;
  try {
    raw = fs.readFileSync(STORE_FILE, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('Unable to read saved Git credentials');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Saved Git credentials are unreadable');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Saved Git credentials are unreadable');
  }
  return parsed as CredentialStore;
}

function writeStore(store: CredentialStore): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempFile = `${STORE_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tempFile, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { fs.chmodSync(tempFile, 0o600); } catch { /* Windows / read-only volume */ }
    fs.renameSync(tempFile, STORE_FILE);
    try { fs.chmodSync(STORE_FILE, 0o600); } catch { /* Windows / read-only volume */ }
  } finally {
    try { fs.unlinkSync(tempFile); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

function credentialsForUser(store: CredentialStore, userId: string): Record<string, StoredCredential> {
  const value = Object.prototype.hasOwnProperty.call(store, userId) ? store[userId] : undefined;
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export async function listGitCredentials(userId: string): Promise<GitCredentialMeta[]> {
  assertUserId(userId);
  const store = readStore();
  return Object.entries(credentialsForUser(store, userId))
    .filter(([, value]) => value && typeof value.username === 'string' && typeof value.password === 'string' && value.password)
    .map(([host, value]) => ({ host, username: value.username }))
    .sort((a, b) => a.host.localeCompare(b.host));
}

export async function saveGitCredential(
  userId: string,
  rawHost: unknown,
  rawUsername: unknown,
  rawPassword: unknown,
): Promise<GitCredentialMeta> {
  assertUserId(userId);
  const host = normalizeGitCredentialHost(rawHost);
  const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  if (!username || username.length > 255 || /[\r\n\0:]/.test(username)) {
    throw new Error('Enter a valid Git username.');
  }
  if (!password || password.length > 4096 || /[\r\n\0]/.test(password)) {
    throw new Error('Enter a valid Git access token or password.');
  }

  await withFileLockAsync('git-credentials', async () => {
    const store = readStore();
    const userCredentials = { ...credentialsForUser(store, userId) };
    Object.defineProperty(userCredentials, host, {
      value: { username, password: sealSecret(password), updatedAt: new Date().toISOString() },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    store[userId] = userCredentials;
    writeStore(store);
  });
  return { host, username };
}

export async function removeGitCredential(userId: string, rawHost: unknown): Promise<boolean> {
  assertUserId(userId);
  const host = normalizeGitCredentialHost(rawHost);
  return withFileLockAsync('git-credentials', async () => {
    const store = readStore();
    const userCredentials = { ...credentialsForUser(store, userId) };
    if (!Object.prototype.hasOwnProperty.call(userCredentials, host)) return false;
    delete userCredentials[host];
    if (Object.keys(userCredentials).length) store[userId] = userCredentials;
    else delete store[userId];
    writeStore(store);
    return true;
  });
}

export async function removeAllGitCredentials(userId: string): Promise<void> {
  assertUserId(userId);
  await withFileLockAsync('git-credentials', async () => {
    const store = readStore();
    if (!Object.prototype.hasOwnProperty.call(store, userId)) return;
    delete store[userId];
    writeStore(store);
  });
}

export async function getGitCredentialForRemote(
  userId: string | undefined,
  rawRemoteUrl: string,
): Promise<GitRemoteCredential | undefined> {
  if (!userId || !USER_ID_RE.test(userId)) return undefined;
  let remote: URL;
  try {
    remote = new URL(rawRemoteUrl);
  } catch {
    return undefined;
  }
  if (remote.protocol !== 'https:' || remote.username || remote.password) return undefined;

  const credentials = credentialsForUser(readStore(), userId);
  const host = remote.host.toLowerCase();
  const stored = Object.prototype.hasOwnProperty.call(credentials, host) ? credentials[host] : undefined;
  if (!stored || typeof stored.username !== 'string' || typeof stored.password !== 'string') return undefined;
  try {
    const password = openSecretStrict(stored.password);
    return password ? { username: stored.username, password } : undefined;
  } catch {
    throw new Error('Saved Git credentials cannot be decrypted. Replace them in the Git panel.');
  }
}
