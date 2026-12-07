/**
 * index.ts
 * Madar — Work Space Development Pro v2
 * Docker-compose app: dashboard + unified code-server IDE + opencode + chat.
 * Each project = isolated container with durable workspace.
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import http from 'http';
import multer from 'multer';

import {
  createProject,
  getProject,
  startProject,
  stopProject,
  removeProject,
  projectLogs,
  getProjectStats,
  checkProjectPorts,
  recreateProject,
  runProjectScript,
  cloneIntoWorkspace,
  duplicateProject,
  validatePortSet,
  reservedMadarPorts,
  canonicalProjectSlug,
  updateProjectPorts,
  updateProjectLimits,
  ensureOpencodeSession,
  HttpError,
  WORKSPACES_ROOT,
} from './services/docker-manager';
import { type ProjectLimits, getHostInfo } from './services/project-limits';
import {
  WORKSPACE_IMAGE_ERRORS,
  WorkspaceImageError,
  getWorkspaceImageStatus,
  refreshWorkspaceImage,
  type WorkspaceImageErrorCode,
} from './services/workspace-image';
import { startJanitor } from './services/workspace-janitor';
import * as studio from './services/opencode-studio';
import { listWorkspaceFiles, readWorkspaceFile, writeWorkspaceFile, renameWorkspacePath, deleteWorkspacePath, resolveProjectSubdir, streamWorkspaceFile } from './services/workspace-files';
import { resolveContainedPath, parseUploadPaths, uploadRelativePath, copyContainedFile, readContainedFile } from './services/workspace-paths-core';
import { loadMeta, readMeta, updateMeta, listMetaSlugs, memberList, writableMemberList } from './services/projects-meta';
import { recordActivity, listActivity } from './services/project-activity';
import {
  checkoutProjectGitBranch,
  commitProjectGit,
  fetchProjectGit,
  listProjectGitRepositories,
  pullProjectGit,
  pushProjectGit,
  stageProjectGitFiles,
  unstageProjectGitFiles,
} from './services/project-git';
import { listGitCredentials, removeAllGitCredentials, removeGitCredential, saveGitCredential } from './services/git-credentials';

import { exportProjectSnapshot, importProjectSnapshot } from './services/project-snapshots';
import { exportProjectZip } from './services/project-zip';
import * as snapAuto from './services/project-snapshots-auto';
import * as digest from './services/project-digest';
import * as suggest from './services/planning-suggest';
import { getIdeStatus } from './services/ide-service';
import { createStatusCache, resolveEmbeddedPort, isLanReachableHost, EMBEDDED_STATUS_DEFAULT_TTL_MS } from './services/embedded-status-core';
import {
  EMBED_COOKIE_NAME,
  embedCookieClearOptions,
  embedCookieOptions,
  embedCookieSecure,
  parseCookies,
} from './services/embed-core';
import { startEmbedProxy, embedProxyListening, EMBED_PROXY_PORT } from './services/embed-proxy';
import { signEmbedToken, verifyEmbedToken, EMBED_TOKEN_TTL_SEC } from './services/user-store';
import { probeEmbeddedPort } from './services/embedded-status-probe';
import { getWorkspaceMount, publicMountInfo, startWorkspaceMountAudit, type WorkspaceMountInfo } from './services/workspaces-mount';
import { detectIp } from './services/server-info';
import { HOST_PORT_MANAGER_PORT, resolveDashboardHostPort, resolveServerPort, boundServerPort } from './services/server-port-core';
import {
  getDashboardPortChange,
  getDashboardPortManagerInfo,
  PortManagerError,
  startDashboardPortChange,
} from './services/host-port-manager';
import { getChatConfig, updateChatConfig, listModels, type ChatConfig } from './services/chat-config';
import {
  listProviders,
  updateProvider,
  getProviderConfig,
  getProviderMeta,
  createProvider,
  deleteProvider,
  findDuplicateByKeyOrHost,
  KNOWN_TEMPLATES,
} from './services/provider-store';
import { detectProvider, checkProvider } from './services/providers-detect';
import { getProjectContext, listProjectsBrief, capText } from './services/project-context';
import * as notes from './services/project-notes';
import * as canvas from './services/project-canvas';
import * as reviews from './services/project-reviews';
import { getIndexStats, retrieveProject, formatRetrievedChunks } from './services/project-index';
import {
  listWebhooks,
  getWebhook,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  toPublic,
} from './services/webhooks-store';
import { sendWebhook } from './services/webhook-sender';
import { startAlertsAutomation, manualClearCrash } from './services/project-alerts';
import { startAttachmentGcSweep } from './services/attachment-gc-sweep';
import { serveStatus, startServeProcess, stopServeProcess } from './services/project-serve';
import { sanitizeServeConfig } from './services/serve-core';
import {
  startDelegation,
  getDelegationState,
  listDelegations,
  getDelegation,
  deleteDelegation,
  type DelegationEntry,
} from './services/opencode-delegate';
import { probeOpencodeServer } from './services/opencode-api';
import * as componentUpdates from './services/component-updates';
import { startBootUpdatesReapply } from './services/updates-boot';
import type { ComponentId } from './services/component-updates';
import { reconcileRunningDelegations } from './services/opencode-delegate-store';
import { getStorageMetrics, invalidateStorageCache } from './services/storage-metrics';
import { getCachedProjects, invalidateProjectsCache } from './services/projects-cache';
import {
  listArchives,
  deleteArchive,
  emptyTrash,
  restoreArchive,
  setOwner as setArchiveOwner,
} from './services/archive-manager';
import {
  listSessions,
  createSession,
  renameSession,
  deleteSession,
} from './services/chat-sessions';
import {
  login,
  signLoginSession,
  changePassword,
  hasUser,
  getUserCount,
  listUsers,
  getUserInfo,
  createUser,
  updateUserRole,
  deleteUser,
  updateUserProfile,
  setUserAvatarExt,
  verifyToken,
  hasProvidersPassword,
  setProvidersPassword,
  removeProvidersPassword,
  issueUnlockToken,
  verifyUnlockToken,
  verifyAccountPassword,
  getUserPermissions,
  resetUserPassword,
  updateUserPermissions,
  revokeAllSessions,
  revokeProvidersUnlocks,
  isTotpEnabled,
  beginTotpSetup,
  enableTotp,
  disableTotp,
  verifyTotpCode,
  verifyPending2faToken,
  getUserByUsername,
} from './services/user-store';
import { initSetupToken, isSetupTokenRequired, performSetup } from './services/setup-token';
import {
  configureTrustedProxy,
  isTrustedProxyPeer,
  trustedProxyExposureWarning,
  trustedProxyWarning,
} from './services/proxy-trust-core';
import { otpauthUri } from './services/totp';
import { buildBackup, restoreFromBackup } from './services/settings-export';
import { publicProject, publicProjects } from './services/docker-manager';
import { recordAudit, listAudit, listUserActivity } from './services/audit-store';
import { getJwtSecret } from './services/jwt-secret';
import { describeJwtSecretRejection } from './services/jwt-secret-core';
import { checkUserWrite, sweepUserWriteBuckets } from './services/user-write-limiter';
import type { UserRole } from './services/user-store';
import { isUserPermissions } from './services/user-permissions-core';
import { authMiddleware, requireAdmin, requireRole, requireProjectAccess, checkProjectAccess, canManageProjectTeamAccess } from './middleware/auth';
import { attachWebSockets } from './ws/ws-server';
import { getPresence } from './ws/ws-presence';
import { notifyCanvasUpdate, notifyCanvasOps } from './ws/ws-canvas';
import { saveAvatar, deleteAvatar, getAvatarPath, validAvatarUserId } from './services/avatar-store';
import { registerChatTeamRoutes } from './services/chat-team-routes';
import { removeUserChannels, ensureProjectChannel, addChannelMember, removeChannelMember, setChannelMemberRole } from './services/chat-team-store';

dotenv.config();

// The signing secret is resolved ONCE by services/jwt-secret.ts — the same
// memoized value every signer AND verifier uses. There is no in-repo default
// any more: a missing, known-weak or too-short JWT_SECRET is refused and the
// app signs with a random secret persisted in the data dir, so a fresh install
// is safe with zero configuration and a restart keeps sessions valid.
const jwtSecretState = getJwtSecret();
if (jwtSecretState.source === 'env') {
  console.log('[madar] JWT signing secret: taken from the JWT_SECRET environment variable.');
} else {
  const line = (text: string) => console.warn(`│  ${text.padEnd(60)}│`);
  console.warn('┌──────────────────────────────────────────────────────────────┐');
  line(`⚠ JWT_SECRET is ${describeJwtSecretRejection(jwtSecretState.envRejection)}.`);
  line('');
  if (jwtSecretState.source === 'file') {
    line('Signing with a secret generated once and kept at:');
    console.warn(`│  ${jwtSecretState.path}`);
    line('It is not a public default: sessions are unforgeable and');
    line('survive restarts. Keep it (it lives in the data volume).');
  } else {
    line('The data dir is NOT writable, so the generated secret is');
    line('in memory only: unforgeable, but every restart signs');
    line('everyone out. Fix the data volume, or set JWT_SECRET.');
  }
  line('');
  line('To take control (or rotate away from anything ever exposed),');
  line('set a long random JWT_SECRET in .env and restart:');
  line('  node -e "console.log(require(\'crypto\').randomBytes(32)');
  line('    .toString(\'hex\'))"');
  line('');
  line('Changing it later signs everyone out; v2 provider keys');
  line('use data/enc.key or WSD_ENC_KEY and stay sealed.');
  line('Legacy enc1 keys need the old WSD_ENCRYPTION_KEY/JWT');
  line('derivation, then re-seal to v2 on the next provider save.');
  console.warn('└──────────────────────────────────────────────────────────────┘');
}

const setupState = initSetupToken();
if (setupState.source === 'open') {
  console.warn('[madar] First-run setup is OPEN: anyone who can reach this port can create the first admin account until it exists. Set WSD_SETUP_TOKEN to require a token.');
}

const app = express();
const trustedProxies = configureTrustedProxy(app, process.env);
for (const warning of [trustedProxyWarning(process.env), trustedProxyExposureWarning(process.env)]) {
  if (warning) console.warn(`[madar] ${warning}`);
}
app.disable('x-powered-by');
const PORT = resolveServerPort(process.env.PORT);
let boundPort = PORT;
const HOST = process.env.HOST || '0.0.0.0';

// Helmet (CSP off — the UI is served from the same origin)
app.use(helmet({ contentSecurityPolicy: false }));
// Compression — registered BEFORE routes so gzip applies to API JSON too,
// not just the static/SPA fallback (Express runs middleware in order).
app.use(compression());
// CORS is opt-in via WSD_CORS_ORIGINS (comma-separated). The UI is always
// same-origin (served by this server; vite dev proxies /api and /ws), so the
// wildcard default of `cors()` would hand every website read access to the
// authenticated API. With no env set no ACAO headers are emitted at all.
const corsOrigins = String(process.env.WSD_CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (corsOrigins.length > 0) {
  app.use(
    cors({
      origin(origin, cb) {
        cb(null, !origin || corsOrigins.includes(origin));
      },
    })
  );
}

app.use(express.json({ limit: '10mb' }));

// ── Rate limiting (simple in-memory, per IP, per scope) ───────
// Fixed-window counters, namespaced per scope so the global limit and the
// stricter dangerous-endpoint limit never contaminate each other's budget.
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW = 60_000; // 1 minute

// Ceilings are env-tunable. Under WSD_TESTING=1 (the compose default for the
// automated-suite container) the global/strict/agent-write/user-admin budgets
// are relaxed so multi-suite teardown never trips them — as is the per-user
// write budget used by integration tests. The auth/unlock/totp brute-force
// scopes stay at their real values (that's what security suites assert).
// Production should keep WSD_TESTING=0/absent.
function rateCeil(envKey: string, dflt: number, testValue: number): number {
  const raw = process.env[envKey];
  const n = raw ? Number(raw) : NaN;
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return process.env.WSD_TESTING === '1' ? testValue : dflt;
}
const RATE_MAX = rateCeil('WSD_RATE_MAX', 240, 4000); // req/min global
const RATE_STRICT_MAX = rateCeil('WSD_RATE_STRICT_MAX', 10, 400); // dangerous endpoints
const RATE_AUTH_MAX = 10; // password-verification endpoints (brute-force guard)
const RATE_USER_ADMIN_MAX = rateCeil('WSD_RATE_USER_ADMIN_MAX', 20, 2000); // admin user provisioning
const RATE_USER_WRITE_MAX = process.env.WSD_TESTING === '1' ? 4000 : 120; // per-user write budget (write-heavy endpoints)
// Resolved once and shared: the workspace-image refresh ceiling defaults to the
// same budget as a component-update apply, and the existing update-apply limiter
// reads the identical resolved value (never a second, drifting rateCeil call).
const RESOLVED_UPDATE_APPLY_MAX = rateCeil('WSD_RATE_UPDATE_APPLY_MAX', 2, 20);
const WORKSPACE_REFRESH_MAX = rateCeil('WSD_RATE_WORKSPACE_REFRESH_MAX', RESOLVED_UPDATE_APPLY_MAX, RESOLVED_UPDATE_APPLY_MAX);
const WORKSPACE_STATUS_MAX = rateCeil('WSD_RATE_WORKSPACE_STATUS_MAX', 60, 600);

// Per-user write limiter — keyed on the authenticated user id (falling back to
// req.ip when no user is present). For NAT-shared deployments a single runaway
// agent can't starve every other user behind the same public IP. The socket
// address is never used as a limiter key.
const userWriteLimiter = (req: any, res: any, next: any) => {
  const retryAfter = checkUserWrite(req?.user?.id, req?.ip, RATE_WINDOW, RATE_USER_WRITE_MAX);
  if (retryAfter > 0) {
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({ error: 'Too many requests. Try again later.' });
  }
  next();
};

/**
 * Should the embed cookie carry `Secure` for THIS request? True when the
 * connection itself is TLS, or when a configured trusted proxy reported https.
 * Off on the documented plain-HTTP LAN, where a `Secure` cookie would be dropped
 * by the browser and the IDE would silently fail to load. The rule itself lives
 * in embed-core so it is unit-tested.
 */
function embedRequestIsSecure(req: any): boolean {
  return embedCookieSecure({
    encrypted: req?.socket?.encrypted === true,
    forwardedProto: String(req?.headers?.['x-forwarded-proto'] || ''),
    trustProxy: isTrustedProxyPeer(req?.socket?.remoteAddress, trustedProxies),
  });
}

function rateLimit(scope: string, windowMs: number, max: number) {
  return (req: any, res: any, next: any) => {
    const ip = String(req.ip ?? 'unknown');
    const now = Date.now();
    const key = `${scope}:${ip}`;
    const entry = rateBuckets.get(key);
    if (!entry || entry.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ error: 'Too many requests. Try again later.' });
    }
    next();
  };
}

// Clean up stale buckets every 2 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateBuckets) {
    if (entry.resetAt <= now) rateBuckets.delete(key);
  }
  sweepUserWriteBuckets();
}, 120_000);

// ── Health check (exempt from rate limiting) ─────────────────
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Madar',
    version: 'BETA',
    timestamp: new Date().toISOString(),
  });
});

// ── Workspace image status + controlled refresh (admin) ───────
// Registered BEFORE the global rate limit and auth middleware on purpose: this
// surface has its own per-IP refresh limiter and its own exact {error,message}
// gate (the generic middleware emits a different body, and a typed service
// failure must map to its own status/error/message — not a bare 500).
function sendWorkspaceImageError(res: any, code: WorkspaceImageErrorCode) {
  const def = WORKSPACE_IMAGE_ERRORS[code];
  return res.status(def.status).json({ error: def.error, message: def.message });
}

function workspaceImageAuth(req: any, res: any, next: any) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const user = verifyToken(token);
  if (!user) return sendWorkspaceImageError(res, 'unauthorized');
  // verifyToken resolves the LIVE role, so a demotion/refusal lands immediately.
  if (user.role !== 'admin') return sendWorkspaceImageError(res, 'forbidden');
  req.user = user;
  next();
}

const workspaceRefreshLimiter = (req: any, res: any, next: any) => {
  const ip = String(req.ip ?? 'unknown');
  const key = `workspace-refresh:${ip}`;
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW });
    return next();
  }
  entry.count += 1;
  if (entry.count > WORKSPACE_REFRESH_MAX) {
    res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
    return sendWorkspaceImageError(res, 'rate_limited');
  }
  next();
};

const workspaceStatusLimiter = (req: any, res: any, next: any) => {
  const ip = String(req.ip ?? 'unknown');
  const key = `workspace-status:${ip}`;
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW });
    return next();
  }
  entry.count += 1;
  if (entry.count > WORKSPACE_STATUS_MAX) {
    res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
    return sendWorkspaceImageError(res, 'rate_limited');
  }
  next();
};

app.get('/api/workspace-image/status', workspaceImageAuth, workspaceStatusLimiter, async (req: any, res) => {
  try {
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    res.json(await getWorkspaceImageStatus(fresh));
  } catch {
    res.status(500).json({ error: 'Internal error', message: 'Unable to read workspace image status' });
  }
});

app.post('/api/workspace-image/refresh', workspaceImageAuth, workspaceRefreshLimiter, async (req: any, res) => {
  try {
    res.json(await refreshWorkspaceImage({ ip: req.ip, userId: req.user?.id }));
  } catch (err: any) {
    const code: WorkspaceImageErrorCode = err instanceof WorkspaceImageError ? err.code : 'workspace_build_failed';
    sendWorkspaceImageError(res, code);
  }
});

// Global rate limit
app.use(rateLimit('global', RATE_WINDOW, RATE_MAX));

// Dedicated brute-force guard for every endpoint that verifies a password.
// Separate scope so login attempts never consume the general API budget
// (and vice versa). 10 attempts/min is far above human usage.
const authLimiter = rateLimit('auth', RATE_WINDOW, RATE_AUTH_MAX);

// Providers unlock gets its OWN budget so lock-picking attempts can neither
// starve legit logins nor have their counting poisoned by them. The
// progressive cooldown below adds the real teeth on top of this.
const unlockLimiter = rateLimit('unlock', RATE_WINDOW, 15);

// User provisioning (admin-gated, so NOT a public brute-force surface — only
// an authenticated admin can spend this budget). Separate from `auth` so the
// suite's user creation never drains the real login-attack budget.
const userAdminLimiter = rateLimit('user-admin', RATE_WINDOW, RATE_USER_ADMIN_MAX);

// Avatar uploads are rare and memory-bound (2 MB buffers) — a dedicated
// low budget keeps one user's uploads from draining the shared write budget.
const avatarLimiter = rateLimit('avatar', RATE_WINDOW, 10);

// ── Uploads (files into an existing project workspace) ────────
const UPLOADS_TMP = '/tmp/wsd-uploads';
fs.mkdirSync(UPLOADS_TMP, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_TMP),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${file.originalname}`),
  }),
  limits: { fileSize: 200 * 1024 * 1024, files: 50 },
});

// Avatar uploads are tiny and validated by magic bytes — keep in memory.
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
});

// ── Auth: setup / login / status / change-password ───────────
app.get('/api/auth/status', (req: any, res) => {
  const exists = hasUser();
  if (!exists) return res.json({ hasUser: false, setupTokenRequired: isSetupTokenRequired() });
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const decoded = token ? verifyToken(token) : null;
  const user = decoded ? getUserInfo(decoded.id) : null;
  res.json({ hasUser: true, setupTokenRequired: isSetupTokenRequired(), user: user ? { ...user, permissions: decoded?.permissions } : null });
});

app.post('/api/auth/setup', authLimiter, async (req, res) => {
  const result = await performSetup({
    username: req.body?.username,
    password: req.body?.password,
    bodyToken: req.body?.setupToken ?? req.body?.token,
    headerToken: req.headers['x-setup-token'],
  });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error, message: result.message });
  }
  recordAudit('setup', true, req.ip, result.user.id);
  res.status(201).json(result.user);
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  // Resolve the attempted account up front so both the 2FA branch and failures
  // tag the correct userId — Account Activity needs "Sign in failed" to land
  // on the target account, not just on the global admin log.
  const auditUser = req.body && typeof req.body.username === 'string' ? getUserByUsername(req.body.username) : undefined;
  try {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'Username and password are required.' });
    const result = await login(String(username), String(password));
    if ('requires2fa' in result) {
      // TOTP is enabled for THIS user — no session until the code verifies.
      // Record the accepted-password step so a correct password that stops at
      // the authenticator still leaves a trace in the account activity log.
      recordAudit('login', true, req.ip, auditUser?.id);
      return res.json(result);
    }
    recordAudit('login', true, req.ip, auditUser?.id);
    res.json(result);
  } catch (err: any) {
    recordAudit('login-failed', false, req.ip, auditUser?.id);
    res.status(401).json({ error: err.message });
  }
});

// Second login factor for 2FA accounts: exchange a pending token plus a
// valid authenticator code for a real session. Tight dedicated budget —
// 6-digit codes must never be guessable at speed.
const totpLimiter = rateLimit('totp', RATE_WINDOW, 8);

app.post('/api/auth/login/verify', totpLimiter, (req: any, res) => {
  const { pendingToken, code } = req.body || {};
  const pendingUserId = verifyPending2faToken(typeof pendingToken === 'string' ? pendingToken : null);
  if (!pendingUserId || !isTotpEnabled(pendingUserId)) {
    return res.status(401).json({ error: 'Login session expired. Sign in again.' });
  }
  const user = getUserInfo(pendingUserId);
  if (!user || !verifyTotpCode(String(code || ''), pendingUserId)) {
    recordAudit('login-2fa-failed', false, req.ip, pendingUserId);
    return res.status(401).json({ error: 'Invalid authenticator code.' });
  }
  const result = signLoginSession(pendingUserId);
  recordAudit('login', true, req.ip, pendingUserId);
  res.json(result);
});

// ── Embedded-surface credential teardown (unauthenticated BY DESIGN) ──
// The HttpOnly madar_embed cookie outlives a dashboard logout by up to 12h, so
// on a shared machine the next person could still load /ide on the proxy port
// (code-server + opencode run as root beside the docker socket). Logout and the
// idle timeout call this to expire the cookie — the honest counterpart to the
// mint.
//
// Deliberately registered BEFORE authMiddleware: the two paths that most need
// it are exactly the ones with no usable session left (a 401 expiry, an idle
// timeout, a token already dropped from localStorage). Nothing server-side
// changes here, so there is no session to verify and nothing to audit: the only
// effect is expiring a cookie in the caller's own jar. Expired cookies are the
// cheap direction to get wrong — a stale cookie is a live 12h credential, a
// cleared one costs the next page load one re-mint.
app.post('/api/embed/session/clear', (req: any, res) => {
  res.setHeader('Set-Cookie', `${EMBED_COOKIE_NAME}=; ${embedCookieClearOptions(embedRequestIsSecure(req))}`);
  res.json({ ok: true });
});

// ── User avatars (public by design: <img> tags carry no auth header) ──
app.get('/api/users/:userId/avatar', (req: any, res) => {
  if (!validAvatarUserId(req.params.userId)) return res.status(404).json({ error: 'No avatar' });
  const p = getAvatarPath(req.params.userId);
  if (!p) return res.status(404).json({ error: 'No avatar' });
  const ext = p.endsWith('.png') ? 'png' : p.endsWith('.webp') ? 'webp' : 'jpeg';
  res.setHeader('Content-Type', `image/${ext}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(p);
});

// ── Auth middleware (protect everything below) ────────────────
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  authMiddleware(req, res, next);
});

// ── Team chat (live messaging + channels + attachments) ──────
registerChatTeamRoutes(app);

// Global security activity log — ADMIN ONLY. Regular users get the
// account-scoped view at /api/auth/me/activity (Profile → Account Activity).
app.get('/api/auth/audit', requireAdmin, (req: any, res) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10) || 50, 1), 100);
  const offset = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);
  res.json(listAudit(limit, offset));
});

// Account Activity: the authenticated user's OWN events (logins, security
// changes, profile edits). Mints only userId-tagged entries — never the
// global log, so a viewer can't read admins' or other users' activity.
app.get('/api/auth/me/activity', (req: any, res) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10) || 50, 1), 100);
  const offset = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);
  res.json(listUserActivity(req.user?.id, limit, offset));
});

// ── Two-factor authentication (TOTP) ──────────────────────────
app.get('/api/auth/2fa/status', (req: any, res) => {
  res.json({ enabled: isTotpEnabled(req.user?.id) });
});

// Enrollment step 1: generate a fresh pending secret. Safe to re-run while
// still unverified — it simply replaces the not-yet-enabled secret.
app.post('/api/auth/2fa/setup', authLimiter, (req: any, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Authentication required.' });
    const { secret } = beginTotpSetup(userId);
    const user = getUserInfo(userId);
    res.json({ secret, uri: otpauthUri(secret, user?.username || 'owner') });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Enrollment step 2: activate once the app proves it can produce valid codes.
app.post('/api/auth/2fa/enable', authLimiter, (req: any, res) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Authentication required.' });
  const { code } = req.body || {};
  if (enableTotp(String(code || ''), userId)) {
    recordAudit('2fa-enabled', true, req.ip, userId);
    return res.json({ ok: true });
  }
  recordAudit('2fa-enabled-failed', false, req.ip, userId);
  res.status(400).json({ error: 'Invalid authenticator code.' });
});

// Turning 2FA off is dangerous → account-password re-auth required.
app.post('/api/auth/2fa/disable', authLimiter, async (req: any, res) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Authentication required.' });
  const { accountPassword } = req.body || {};
  if (!accountPassword) return res.status(400).json({ error: 'Account password is required.' });
  if (!(await verifyAccountPassword(String(accountPassword), userId))) {
    recordAudit('2fa-disabled-failed', false, req.ip, userId);
    return res.status(401).json({ error: 'Account password is incorrect.' });
  }
  disableTotp(userId);
  recordAudit('2fa-disabled', true, req.ip, userId);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', authLimiter, async (req: any, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current and new password are required.' });
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Authentication required.' });
    const { token } = await changePassword(String(currentPassword), String(newPassword), userId);
    recordAudit('password-change', true, req.ip, userId);
    res.json({ ok: true, token });
  } catch (err: any) {
    recordAudit('password-change-failed', false, req.ip, req.user?.id);
    res.status(400).json({ error: err.message });
  }
});

// Logout everywhere: invalidate every issued session token.
app.post('/api/auth/logout-all', authLimiter, async (req: any, res) => {
  try {
    const { accountPassword } = req.body || {};
    if (!accountPassword) return res.status(400).json({ error: 'Account password is required.' });
    await revokeAllSessions(String(accountPassword));
    recordAudit('logout-all', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('logout-all-failed', false, req.ip, req.user?.id);
    res.status(err?.status || 400).json({ error: err.message });
  }
});

// ── Providers lock (optional second-layer password) ───────────
app.get('/api/providers-lock', (_req, res) => {
  res.json({ enabled: hasProvidersPassword() });
});

// Unlock verifies a password — brute-force guard (dedicated unlock limiter +
// progressive cooldown) + audit trail apply here.
app.post('/api/providers/unlock', unlockLimiter, async (req: any, res) => {
  const ip = String(req.ip ?? 'unknown');
  const cd = unlockCooldownRemainingSec(ip);
  if (cd > 0) {
    res.set('Retry-After', String(cd));
    return res.status(429).json({ error: `Too many failed unlock attempts. Try again in ${Math.ceil(cd / 60)} minute(s).` });
  }
  const { password } = req.body || {};
  if (!hasProvidersPassword()) return res.json({ ok: true, unlocked: true });
  const result = await issueUnlockToken(String(password || ''), String(req.user?.jti || ''));
  if (!result) {
    const st = unlockFails.get(ip) || { count: 0, until: 0 };
    st.count += 1;
    if (st.count >= UNLOCK_FAIL_LIMIT) {
      st.until = Date.now() + UNLOCK_COOLDOWN_MS;
      st.count = 0;
      recordAudit('providers-unlock-cooldown', false, req.ip, req.user?.id);
    }
    unlockFails.set(ip, st);
    recordAudit('providers-unlock-failed', false, req.ip, req.user?.id);
    return res.status(401).json({ error: 'Incorrect providers password.' });
  }
  unlockFails.delete(ip);
  recordAudit('providers-unlock', true, req.ip, req.user?.id);
  res.json({ ok: true, unlockToken: result.unlockToken, expiresInSec: result.expiresInSec });
});

// "Lock now" — invalidate every outstanding unlock token across all
// tabs/devices. Main-JWT auth only; no password re-entry needed because
// locking is the defensive direction.
app.post('/api/providers/relock', (req: any, res) => {
  if (!hasProvidersPassword()) return res.json({ ok: true, locked: false });
  revokeProvidersUnlocks();
  recordAudit('providers-relock', true, req.ip, req.user?.id);
  res.json({ ok: true, locked: true });
});

// Set or change the providers lock password — requires account re-auth.
// On success the response carries a ready-to-use unlock token so the
// current session does not get locked out of the page it just protected.
app.post('/api/auth/providers-password', authLimiter, async (req: any, res) => {
  try {
    const { accountPassword, newPassword } = req.body || {};
    if (!accountPassword || !newPassword) {
      return res.status(400).json({ error: 'Account password and new providers password are required.' });
    }
    await setProvidersPassword(String(accountPassword), String(newPassword), req.user?.id);
    recordAudit('providers-lock-change', true, req.ip, req.user?.id);
    const unlock = await issueUnlockToken(String(newPassword), String(req.user?.jti || ''));
    res.json({
      ok: true,
      enabled: true,
      ...(unlock ? { unlockToken: unlock.unlockToken, expiresInSec: unlock.expiresInSec } : {}),
    });
  } catch (err: any) {
    recordAudit('providers-lock-change-failed', false, req.ip, req.user?.id);
    res.status(err?.message?.includes('incorrect') ? 401 : 400).json({ error: err.message });
  }
});

// Remove the providers lock entirely — requires account re-auth.
app.delete('/api/auth/providers-password', authLimiter, async (req: any, res) => {
  try {
    const { accountPassword } = req.body || {};
    if (!accountPassword) return res.status(400).json({ error: 'Account password is required.' });
    await removeProvidersPassword(String(accountPassword), req.user?.id);
    recordAudit('providers-lock-change', true, req.ip, req.user?.id);
    res.json({ ok: true, enabled: false });
  } catch (err: any) {
    recordAudit('providers-lock-change-failed', false, req.ip, req.user?.id);
    res.status(err?.message?.includes('not enabled') ? 409 : 401).json({ error: err.message });
  }
});

// ── Settings backup (export / import) ─────────────────────────
// Admin-only. Both operations require account re-auth. Exports never contain
// API keys.

app.post('/api/settings/export', requireAdmin, authLimiter, async (req: any, res) => {
  const accountPassword = String((req.body?.accountPassword) || '');
  if (!(await verifyAccountPassword(accountPassword, req.user?.id))) {
    return res.status(401).json({ error: 'Account password is incorrect.' });
  }
  try {
    recordAudit('backup-export', true, req.ip, req.user?.id);
    const backup = buildBackup('BETA');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="madar-backup-${new Date().toISOString().slice(0, 10)}.json"`
    );
    res.json(backup);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings/import', requireAdmin, authLimiter, async (req: any, res) => {
  try {
    const { accountPassword, backup } = req.body || {};
    if (!accountPassword) return res.status(400).json({ error: 'Account password is required.' });
    if (!(await verifyAccountPassword(String(accountPassword), req.user?.id))) {
      return res.status(401).json({ error: 'Account password is incorrect.' });
    }
    const result = restoreFromBackup(backup);
    recordAudit('backup-import', true, req.ip, req.user?.id);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(err?.status || 500).json({ error: err.message });
  }
});

// ── User management (admin only) ──────────────────────────────

/**
 * Privacy filter shared by every user-LIST surface: once a member opts out
 * (profile.emailVisible === false) their email is readable ONLY by themselves —
 * the exact rule of GET /api/users/:userId/profile. Read copy only, never the
 * stored record. CWE-359: any authenticated user could previously read hidden
 * emails straight off the roster.
 */
function withEmailPrivacy(
  users: ReturnType<typeof listUsers>,
  viewerId?: string
): ReturnType<typeof listUsers> {
  return users.map((u) =>
    u.id === viewerId
      ? u
      : { ...u, profile: u.profile?.emailVisible === false ? { ...u.profile, email: undefined } : u.profile }
  );
}

app.get('/api/users', (req: any, res) => {
  res.json(withEmailPrivacy(listUsers(), req.user?.id));
});

// Team overview — every user + their project memberships (owner/admin/editor/
// viewer). Admin-only roster for the admin Team page; the project-level Team
// tab stays served by the open GET /api/users route (members may view it).
app.get('/api/users/with-memberships', requireAdmin, (req: any, res) => {
  const users = withEmailPrivacy(listUsers(), req.user?.id);
  const memberships = new Map<string, Array<{ slug: string; name: string; role: string; isOwner: boolean }>>();
  for (const slug of listMetaSlugs()) {
    const meta = loadMeta(slug);
    if (!meta) continue;
    const ownerId = meta.ownerId;
    const projectName = meta.name || slug;
    const seen = new Set<string>([ownerId || '']);
    if (ownerId) {
      const list = memberships.get(ownerId) || [];
      list.push({ slug, name: projectName, role: 'admin', isOwner: true });
      memberships.set(ownerId, list);
    }
    for (const m of memberList(meta)) {
      if (!m.userId || seen.has(m.userId)) continue;
      seen.add(m.userId);
      const list = memberships.get(m.userId) || [];
      list.push({ slug, name: projectName, role: m.role, isOwner: false });
      memberships.set(m.userId, list);
    }
  }
  const enriched = users.map((u) => ({
    ...u,
    permissions: getUserPermissions(u.id),
    memberships: (memberships.get(u.id) || []).slice(0, 50),
  }));
  res.json({ users: enriched });
});

app.post('/api/users', requireAdmin, userAdminLimiter, async (req: any, res) => {
  try {
    const { username, password, role } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'Username and password are required.' });
    const result = await createUser(String(username), String(password), (role as any) || 'editor', req.user?.id);
    recordAudit('user-created', true, req.ip, result.id);
    res.status(201).json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/users/:userId/role', requireAdmin, authLimiter, async (req: any, res) => {
  const { role, accountPassword } = req.body || {};
  if (!['admin', 'editor', 'viewer'].includes(String(role))) {
    return res.status(400).json({ error: 'Invalid role. Must be admin, editor, or viewer.' });
  }
  // An admin must never demote their own system role — the platform would be
  // left without an admin (mirrors the self-delete guard below).
  if (req.params.userId === req.user?.id && String(role) !== 'admin') {
    return res.status(400).json({ error: 'Cannot change your own role.' });
  }
  // Role changes are sudo ops: the acting admin must re-confirm the account
  // password (rate-limited via authLimiter to protect the new credential check).
  if (!accountPassword || !String(accountPassword).length) {
    return res.status(400).json({ error: 'Account password is required to change roles.' });
  }
  if (!(await verifyAccountPassword(String(accountPassword), req.user?.id))) {
    recordAudit('user-role-change-failed', false, req.ip, req.user?.id);
    return res.status(401).json({ error: 'Account password is incorrect.' });
  }
  const ok = updateUserRole(req.params.userId, role as any);
  if (!ok) return res.status(404).json({ error: 'User not found.' });
  const targetInfo = getUserInfo(req.params.userId);
  recordAudit('user-role-changed', true, req.ip, req.params.userId, {
    role: String(role),
    username: targetInfo?.username || req.params.userId,
  });
  res.json({ ok: true });
});

app.patch('/api/users/:userId/permissions', requireAdmin, authLimiter, async (req: any, res) => {
  const { permissions, accountPassword } = req.body || {};
  if (!isUserPermissions(permissions)) {
    return res.status(400).json({ error: 'Both project permissions must be booleans.' });
  }
  if (!accountPassword || !String(accountPassword).length) {
    return res.status(400).json({ error: 'Account password is required to change permissions.' });
  }
  if (!(await verifyAccountPassword(String(accountPassword), req.user?.id))) {
    recordAudit('user-permissions-change-failed', false, req.ip, req.user?.id);
    return res.status(401).json({ error: 'Account password is incorrect.' });
  }
  if (!getUserInfo(req.params.userId)) return res.status(404).json({ error: 'User not found.' });
  if (!updateUserPermissions(req.params.userId, permissions)) {
    return res.status(404).json({ error: 'User not found.' });
  }
  const targetInfo = getUserInfo(req.params.userId);
  recordAudit('user-permissions-changed', true, req.ip, req.params.userId, {
    username: targetInfo?.username || req.params.userId,
    projectWrite: permissions.projectWrite,
    projectTeam: permissions.projectTeam,
  });
  res.json({ ok: true });
});

app.patch('/api/users/:userId/password', requireAdmin, authLimiter, async (req: any, res) => {
  const { accountPassword, newPassword } = req.body || {};
  if (req.params.userId === req.user?.id) {
    return res.status(400).json({ error: 'Use the account password page to change your own password.' });
  }
  if (!getUserInfo(req.params.userId)) return res.status(404).json({ error: 'User not found.' });
  if (typeof newPassword !== 'string' || !newPassword) return res.status(400).json({ error: 'New password is required.' });
  if (typeof accountPassword !== 'string' || !accountPassword) return res.status(400).json({ error: 'Account password is required.' });
  if (!(await verifyAccountPassword(accountPassword, req.user?.id))) {
    recordAudit('user-password-reset-failed', false, req.ip, req.user?.id);
    return res.status(401).json({ error: 'Account password is incorrect.' });
  }
  try {
    await resetUserPassword(req.params.userId, newPassword);
    const targetInfo = getUserInfo(req.params.userId);
    recordAudit('user-password-reset', true, req.ip, req.params.userId, {
      username: targetInfo?.username || req.params.userId,
    });
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/users/:userId', requireAdmin, userAdminLimiter, async (req: any, res) => {
  // Prevent admin from deleting themselves
  if (req.params.userId === req.user?.id) {
    return res.status(400).json({ error: 'Cannot delete your own account.' });
  }
  if (!getUserInfo(req.params.userId)) {
    return res.status(404).json({ error: 'User not found.' });
  }
  // Users who own projects must hand them over first — deleting them would
  // leave a dangling ownerId (an orphaned project nobody can transfer but a
  // system admin). Refuse with the project names so the admin knows what to do.
  const owned: string[] = [];
  for (const slug of listMetaSlugs()) {
    const meta = loadMeta(slug);
    // `|| slug` (and dropping the `meta.name` guard): a name-less legacy meta
    // must still count as owned — otherwise the delete would proceed and strand
    // a dangling ownerId. Name is mandatory at creation (validateProjectSpec),
    // so this is purely defensive.
    if (meta && meta.ownerId === req.params.userId) owned.push(meta.name || slug);
  }
  if (owned.length) {
    return res.status(400).json({
      error: `Cannot delete this user while they own projects: ${owned.join(', ')}. Transfer ownership first.`,
    });
  }
  // Capture username before deletion for audit details
  const deletedUserInfo = getUserInfo(req.params.userId);
  const deletedUsername = deletedUserInfo?.username || req.params.userId;
  try {
    await removeAllGitCredentials(req.params.userId);
  } catch (err) {
    console.error('[users] failed to remove Git credentials for deleted user:', err);
    return res.status(500).json({ error: 'Could not remove this user’s saved Git credentials.' });
  }
  const ok = deleteUser(req.params.userId);
  if (!ok) return res.status(404).json({ error: 'User not found.' });
  deleteAvatar(req.params.userId); // best-effort avatar cleanup
  removeUserChannels(req.params.userId).catch(() => { /* best-effort on chat state */ });
  // Clean up membership rows from all project meta files (F5).
  // Only projects that ACTUALLY carry a row for the deleted user are touched:
  // updateMeta ALWAYS rewrites meta.json, so calling it unconditionally rewrote
  // every store on every user delete. Worse, writableMemberList injects
  // `members: []` into a LEGACY store (no `members` key), silently disabling the
  // legacy no-membership access fallback. A read-only memberList probe
  // (fail-closed) skips both cases before any write — a legacy doc has no row
  // and is therefore left byte-for-byte untouched.
  let membershipsChanged = false;
  try {
    for (const slug of listMetaSlugs()) {
      try {
        const existing = loadMeta(slug);
        if (!existing) continue;
        if (!memberList(existing).some((m) => m.userId === req.params.userId)) continue;
        updateMeta(slug, (meta) => {
          const members = writableMemberList(meta);
          meta.members = members.filter((m) => m.userId !== req.params.userId);
        });
        membershipsChanged = true;
      } catch (err) {
        // Best-effort per slug: ignore individual failures
        console.warn(`[users] Failed to clean memberships for project ${slug}:`, err);
      }
    }
  } catch (err) {
    // Best-effort: ignore cleanup failures
    console.warn('[users] Failed to iterate project slugs for membership cleanup:', err);
  }
  // F6: the projects-list cache resolves owner/member usernames from users.json,
  // so a deleted user can only surface there via an ownerId (blocked above) or a
  // membership row — exactly what changed. No change ⇒ nothing stale ⇒ skip the
  // invalidation instead of churning the cache on every user delete.
  if (membershipsChanged) invalidateProjectsCache();
  recordAudit('user-deleted', true, req.ip, req.params.userId, { username: deletedUsername });
  res.json({ ok: true });
});

// ── User profile & avatars ────────────────────────────────────

app.get('/api/users/me/profile', (req: any, res) => {
  const info = getUserInfo(req.user?.id);
  if (!info) return res.status(404).json({ error: 'User not found' });
  const { id, username, role, createdAt, profile } = info;
  res.json({ id, username, role, createdAt, profile: profile || {} });
});

app.get('/api/users/:userId/profile', (req: any, res) => {
  if (!validAvatarUserId(req.params.userId)) return res.status(404).json({ error: 'User not found' });
  const info = getUserInfo(req.params.userId);
  if (!info) return res.status(404).json({ error: 'User not found' });
  const { id, username, role, createdAt, profile } = info;
  const visible = { ...(profile || {}) };
  // Privacy: only the OWNER's /me route and admin surfaces see the email when
  // the owner opted out. This route is read by any authenticated member — hide
  // the email (read copy only, never the stored record) when hidden.
  if (req.user?.id !== req.params.userId && visible.email && visible.emailVisible === false) {
    delete visible.email;
  }
  res.json({ id, username, role, createdAt, profile: visible });
});

app.put('/api/users/me/profile', userWriteLimiter, (req: any, res) => {
  try {
    const { displayName, email, bio, emailVisible } = req.body || {};
    const updated = updateUserProfile(req.user?.id, { displayName, email, bio, emailVisible });
    if (!updated) return res.status(404).json({ error: 'User not found.' });
    recordAudit('profile-update', true, req.ip, req.user?.id);
    res.json(updated);
  } catch (err: any) {
    recordAudit('profile-update', false, req.ip, req.user?.id);
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/users/:userId/profile', requireAdmin, userWriteLimiter, (req: any, res) => {
  try {
    if (!validAvatarUserId(req.params.userId)) return res.status(404).json({ error: 'User not found' });
    const { displayName, email, bio, emailVisible } = req.body || {};
    const updated = updateUserProfile(req.params.userId, { displayName, email, bio, emailVisible });
    if (!updated) return res.status(404).json({ error: 'User not found.' });
    recordAudit('profile-update', true, req.ip, req.params.userId);
    res.json(updated);
  } catch (err: any) {
    recordAudit('profile-update', false, req.ip, req.params.userId);
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/users/me/avatar', avatarLimiter, userWriteLimiter, avatarUpload.single('avatar'), (req: any, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image file provided.' });
    const ext = saveAvatar(req.user?.id, req.file.buffer);
    if (!setUserAvatarExt(req.user?.id, ext)) return res.status(404).json({ error: 'User not found.' });
    recordAudit('avatar-upload', true, req.ip, req.user?.id);
    res.json({ avatarUrl: `/api/users/${req.user?.id}/avatar` });
  } catch (err: any) {
    recordAudit('avatar-upload', false, req.ip, req.user?.id);
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/users/me/avatar', userWriteLimiter, (req: any, res) => {
  try {
    if (deleteAvatar(req.user?.id)) {
      setUserAvatarExt(req.user?.id, null);
      recordAudit('avatar-remove', true, req.ip, req.user?.id);
    }
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('avatar-remove', false, req.ip, req.user?.id);
    res.status(400).json({ error: err.message });
  }
});

// ── Server info / networking ─────────────────────────────────
function sendPortManagerError(res: any, error: unknown) {
  if (error instanceof PortManagerError) {
    return res.status(error.statusCode).json({
      error: error.message,
      message: error.statusCode === 503
        ? 'Automatic port management is not available on this installation.'
        : undefined,
    });
  }
  return res.status(502).json({ error: 'Automatic port manager request failed' });
}

app.get('/api/server/port-change', requireAdmin, async (_req: any, res: any) => {
  try {
    res.json(await getDashboardPortManagerInfo());
  } catch (error) {
    sendPortManagerError(res, error);
  }
});

app.post('/api/server/port-change', requireAdmin, userWriteLimiter, async (req: any, res: any) => {
  const { port, expectedPort } = req.body ?? {};
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || port === HOST_PORT_MANAGER_PORT || port === EMBED_PROXY_PORT) {
    return res.status(400).json({ error: 'Invalid dashboard port' });
  }
  if (!Number.isSafeInteger(expectedPort) || expectedPort < 1024 || expectedPort > 65535) {
    return res.status(400).json({ error: 'Invalid current dashboard port' });
  }
  if (expectedPort !== resolveDashboardHostPort(process.env.WSD_PORT)) {
    return res.status(409).json({ error: 'stale_port' });
  }
  try {
    res.status(202).json(await startDashboardPortChange(port, expectedPort));
  } catch (error) {
    sendPortManagerError(res, error);
  }
});

app.get('/api/server/port-change/:operationId', requireAdmin, async (req: any, res: any) => {
  try {
    res.json(await getDashboardPortChange(String(req.params.operationId ?? '')));
  } catch (error) {
    sendPortManagerError(res, error);
  }
});

app.get('/api/server/info', async (_req, res) => {
  const ips = detectIp();
  const host = await getHostInfo();
  res.json({
    version: 'BETA',
    lanIp: ips.lanIp,
    tailscaleIp: ips.tailscaleIp,
    basePort: boundPort,
    dashboardHostPort: resolveDashboardHostPort(process.env.WSD_PORT),
    embeddedProxyPort: EMBED_PROXY_PORT,
    hostCpu: host.cpu,
    hostMemBytes: host.memBytes,
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// ── Chatbot info ─────────────────────────────────────────────
app.get('/api/chat/info', async (_req, res) => {
  const cfg = getChatConfig();
  const models = await listModels(cfg.provider);
  const providers = listProviders().map((p) => ({ id: p.id, name: p.name, type: p.type, enabled: p.enabled }));
  res.json({ ...cfg, models, providers });
});

// Update chat configuration (provider / model / language / system prompt / temperature)
// Admin-only: the global chat config steers the LLM for EVERY user + the @madar
// bot — changing the provider/model/system prompt is a platform-level decision.
app.post('/api/chat/config', requireAdmin, (req, res) => {
  try {
    const { provider, model, systemPrompt, language, temperature } = req.body || {};
    const patch: Partial<ChatConfig> = {};
    if (typeof provider === 'string' && provider.trim() && getProviderMeta(provider)) {
      patch.provider = provider;
    }
    if (typeof model === 'string' && model.trim()) patch.model = model.trim().slice(0, 200);
    if (typeof systemPrompt === 'string') patch.systemPrompt = systemPrompt.slice(0, 20000);
    if (language === 'auto' || language === 'ar' || language === 'en') patch.language = language;
    if (typeof temperature === 'number' && temperature >= 0 && temperature <= 2) patch.temperature = temperature;
    res.json(updateChatConfig(patch));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// List models available from a provider (any configured provider id)
app.get('/api/chat/models', async (req, res) => {
  const requested = String(req.query.provider || '');
  const provider = requested && getProviderMeta(requested) ? requested : getChatConfig().provider;
  const models = await listModels(provider);
  res.json({ models });
});

// Preview the project-awareness context that will be injected into the model
app.get('/api/chat/context', async (req: any, res) => {
  const project = String(req.query.project || '').trim();
  if (!project) {
    return res.status(400).json({ error: 'Missing project query (use "all" or a project slug)' });
  }
  try {
    // F1: this route used to hand ANY authenticated user the full context of
    // ANY project — WSD_PROJECT.md goals, key files, small source files, code
    // signatures and recent container logs — while the WebSocket that CONSUMES
    // this same context is member-gated (ws-chat: read=viewer, write=editor).
    // Gate it at the same level, and fold ONCE to the canonical slug BEFORE the
    // gate: a raw near-miss ("my-project!") used to miss the meta store, trip
    // the legacy no-meta fallback and pass, while downstream resolved the real
    // project — the exact hole /api/opencode/open was fixed for (see the
    // canonicalize-before-the-gate rule there). 'all' stays ungated:
    // listProjectsBrief is tail-only and every authenticated user can already
    // read /api/projects.
    let scope = project;
    if (project !== 'all') {
      const canonical = canonicalProjectSlug(project);
      if (!canonical) return res.status(400).json({ error: 'Project slug is invalid' });
      const { allowed } = checkProjectAccess(req.user.id, req.user.role, canonical, 'viewer', req.user.permissions);
      if (!allowed) return res.status(403).json({ error: 'Access denied to this project' });
      // Everything below acts on the SAME canonical value the gate authorised.
      scope = canonical;
    }
    const ctx = scope === 'all' ? await listProjectsBrief() : await getProjectContext(scope);
    let indexStats;
    if (scope !== 'all') {
      indexStats = getIndexStats(scope);
      const query = String(req.query.query || '').trim();
      if (query) {
        const ret = await retrieveProject(scope, query, 6);
        const block = formatRetrievedChunks(ret);
        if (block) ctx.text = capText(`${ctx.text}\n\n${block}`, 24000).text;
      }
    }
    res.json({ ...ctx, indexStats });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// F1 siblings: the chat-session store is keyed by PROJECT, yet these four
// routes were open to any authenticated user — an outsider could list, create,
// rename and DELETE another project's conversation history (and, with
// `project=..`, walk straight into the traversal this round also closed). Same
// gate as /api/chat/context: reads are viewer-level, mutations editor-level,
// matching what ws-chat/ws-agent admit for the same scope. No `project` = the
// caller's own unscoped/global rows, which stay ungated.
function chatSessionGate(req: any, project: string, level: 'viewer' | 'editor'): string | null {
  if (!project) return null; // global rows — no project to authorise against
  const canonical = canonicalProjectSlug(project);
  if (!canonical) return 'Project slug is invalid';
  const { allowed } = checkProjectAccess(req.user.id, req.user.role, canonical, level, req.user.permissions);
  return allowed ? null : 'Access denied to this project';
}

// ── Chat sessions (per-project conversation history) ──────────
app.get('/api/chat/sessions', (req: any, res) => {
  const project = String(req.query.project || '').trim() || undefined;
  const denied = project ? chatSessionGate(req, project, 'viewer') : null;
  if (denied) return res.status(denied === 'Project slug is invalid' ? 400 : 403).json({ error: denied });
  res.json({ sessions: listSessions(project) });
});

app.post('/api/chat/sessions', userWriteLimiter, (req: any, res) => {
  const { name, project } = req.body || {};
  const raw = typeof project === 'string' ? project.trim() : '';
  const denied = chatSessionGate(req, raw, 'editor');
  if (denied) return res.status(denied === 'Project slug is invalid' ? 400 : 403).json({ error: denied });
  res.status(201).json({ session: createSession({ project: raw || undefined, name }) });
});

app.put('/api/chat/sessions/:chatId', (req: any, res) => {
  const project = String(req.query.project || '').trim() || undefined;
  const denied = project ? chatSessionGate(req, project, 'editor') : null;
  if (denied) return res.status(denied === 'Project slug is invalid' ? 400 : 403).json({ error: denied });
  const name = String(req.body?.name || '').trim();
  const session = renameSession(project, req.params.chatId, name);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json({ session });
});

app.delete('/api/chat/sessions/:chatId', (req: any, res) => {
  const project = String(req.query.project || '').trim() || undefined;
  const denied = project ? chatSessionGate(req, project, 'editor') : null;
  if (denied) return res.status(denied === 'Project slug is invalid' ? 400 : 403).json({ error: denied });
  if (!deleteSession(project, req.params.chatId)) {
    return res.status(404).json({ error: 'Session not found' });
  }
  res.json({ ok: true });
});

// ── Providers (API key management, protected by authMiddleware) ──

// Optional second-layer lock: when a providers password is configured, all
// management endpoints require a short-lived scoped unlock token. Chat and
// agent LLM calls are server-side and unaffected.
function providersLockMiddleware(req: any, res: any, next: any) {
  if (!hasProvidersPassword()) return next();
  const token = String(req.headers['x-providers-unlock'] || '');
  // Unlock tokens are bound to the requesting session's jti — a stolen
  // token replayed from another session (or without one) is rejected.
  const sid = String(req.user?.jti || '');
  if (verifyUnlockToken(token, sid)) return next();
  res.status(403).json({ error: 'providers_locked' });
}

// Progressive brute-force cooldown for providers unlock failures:
// UNLOCK_FAIL_LIMIT consecutive wrong passwords from one IP triggers a
// silent-to-attacker cooldown window on top of the dedicated unlock limiter.
const UNLOCK_FAIL_LIMIT = 5;
const UNLOCK_COOLDOWN_MS = 15 * 60 * 1000;
const unlockFails = new Map<string, { count: number; until: number }>();

function unlockCooldownRemainingSec(ip: string): number {
  const st = unlockFails.get(ip);
  if (!st?.until) return 0;
  const remainMs = st.until - Date.now();
  if (remainMs <= 0) {
    unlockFails.delete(ip);
    return 0;
  }
  return Math.ceil(remainMs / 1000);
}

// Lightweight picker list for dropdowns (Agents modal etc.) — no secrets,
// stays reachable even when the providers lock is enabled.
app.get('/api/providers/options', (_req, res) => {
  const options = listProviders().map((p) => ({ id: p.id, name: p.name, type: p.type, enabled: p.enabled }));
  res.json({ providers: options });
});

app.get('/api/providers/templates', (_req, res) => {
  res.json({ templates: KNOWN_TEMPLATES });
});

const providersManagement: Array<(req: any, res: any, next: any) => void> = [providersLockMiddleware];

app.get('/api/providers', requireAdmin, providersManagement, (_req: any, res: any) => {
  res.json({ providers: listProviders() });
});

app.post('/api/providers/detect', requireAdmin, providersManagement, async (req: any, res: any) => {
  try {
    const { apiKey, host } = req.body || {};
    const result = await detectProvider({ apiKey, host });
    res.json(result);
  } catch (err: any) {
    res.status(err?.status || 500).json({ error: err.message });
  }
});

app.post('/api/providers', requireAdmin, providersManagement, async (req: any, res: any) => {
  try {
    const { name, host, type, apiKey, enabled, auth } = req.body || {};
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';

    let finalHost = typeof host === 'string' ? host.trim() : '';
    let finalType = type;
    if (finalHost) {
      const dup = findDuplicateByKeyOrHost(key, finalHost, type);
      if (dup) {
        res.status(409).json({ error: `A provider with this ${key ? 'API key' : 'host'} already exists (${dup.name})` });
        return;
      }
    } else {
      // No host → detect everything from the API key in the background.
      const result = await detectProvider({ apiKey: key });
      if (!result.provider) {
        res.status(400).json({
          error: 'detection_required',
          message: 'Could not auto-detect a provider from this API key. Pick a template or enter the host manually.',
          tried: result.tried,
        });
        return;
      }
      const dup = findDuplicateByKeyOrHost(key);
      if (dup) {
        res.status(409).json({ error: `A provider with this API key already exists (${dup.name})` });
        return;
      }
      finalHost = result.provider.host;
      finalType = result.provider.type;
    }

    const provider = createProvider({ name, host: finalHost, type: finalType, apiKey: key, enabled, auth });
    res.status(201).json({ provider });
  } catch (err: any) {
    res.status(err?.status || 500).json({ error: err.message });
  }
});

app.put('/api/providers/:id', requireAdmin, providersManagement, (req: any, res: any) => {
  try {
    const id = String(req.params.id || '');
    if (!getProviderMeta(id)) {
      res.status(404).json({ error: 'Unknown provider' });
      return;
    }
    const { name, host, apiKey, enabled, type, auth } = req.body || {};
    if (typeof apiKey === 'string' && apiKey.trim()) {
      const dup = findDuplicateByKeyOrHost(apiKey.trim());
      if (dup && dup.id !== id) {
        res.status(409).json({ error: `A provider with this API key already exists (${dup.name})` });
        return;
      }
    }
    const provider = updateProvider(id, { name, host, apiKey, enabled, type, auth });
    res.json({ provider });
  } catch (err: any) {
    res.status(err?.status || 500).json({ error: err.message });
  }
});

app.delete('/api/providers/:id', requireAdmin, providersManagement, (req: any, res: any) => {
  try {
    const id = String(req.params.id || '');
    deleteProvider(id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err?.status || 500).json({ error: err.message });
  }
});

app.post('/api/providers/:id/test', requireAdmin, providersManagement, async (req: any, res: any) => {
  const id = String(req.params.id || '');
  if (!getProviderMeta(id)) {
    res.status(404).json({ error: 'Unknown provider' });
    return;
  }
  const cfg = getProviderConfig(id);
  const r = await checkProvider(cfg.type, cfg.host, cfg.apiKey, cfg.auth);
  res.json({ ok: r.ok, status: r.status, modelCount: r.modelCount, verified: r.verified, error: r.error });
});

// ── Unified Web IDE status (running + host port) ──────────────
// `?fresh=1` bypasses the probe cache (same convention as GET /api/storage).
// Both status routes below are readable by ANY authenticated user, so the
// absolute host path of the checkout is admin-only: the verdict (state, reason,
// verification) stays, the path does not.
function forCaller<T extends { workspace: WorkspaceMountInfo }>(payload: T, req: any): T {
  return { ...payload, workspace: publicMountInfo(payload.workspace, req.user?.role === 'admin') };
}

app.get('/api/ide/status', async (req, res) => {
  try {
    const fresh = req.query?.fresh === '1' || req.query?.fresh === 'true';
    res.json({ ide: forCaller(await getIdeStatus({ fresh }), req) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── opencode web status ──────────────────────────────────────
// resolveEmbeddedPort (not `Number(env) || 4096`): a junk WSD_OPENCODE_PORT must
// degrade to 4096 exactly like WSD_IDE_PORT does in ide-service.ts, otherwise a
// -1/99999 value reaches the client as a broken iframe `src` and net.connect
// throws ERR_SOCKET_BAD_PORT synchronously.
//
// Two ports, deliberately: the INTERNAL one is where opencode actually listens
// (loopback, probed below), the REPORTED one is the authenticated proxy port the
// browser must use — opencode's own 4096 is no longer published, so reporting
// it would hand the client a dead endpoint.
const OPENCODE_INTERNAL_PORT = resolveEmbeddedPort(process.env.WSD_OPENCODE_PORT, 4096);

// Plain TCP connect, identical to the IDE probe (ide-service.ts): we only need
// to know that something is LISTENING, so the status line + headers + body of
// an HTTP GET are pure cost. Measured in-container: connect p50 1ms / max 5ms
// vs `GET /` p50 63ms / max 97ms, and a cold opencode was seen answering a
// full HTTP GET in up to 1.85s — which an HTTP-shaped 1.5s budget misreads as
// "offline" exactly right after an update or a restart. A stopped service
// still fails instantly (ECONNREFUSED on loopback), so the wider ceiling is
// free in the common case and bounded against a wedged process.
//
// The proxy is part of the answer for the same reason as on the IDE route: it
// is the only route the browser has, so a bind failure must read as NOT running
// rather than as a healthy opencode behind a dead port.
async function opencodeRunning(): Promise<boolean> {
  if (!embedProxyListening()) return false;
  return probeEmbeddedPort(OPENCODE_INTERNAL_PORT);
}

// Same probe contract as the IDE status: short TTL + singleflight, a failed
// probe is an honest `running:false` (never a 500), and `?fresh=1` bypasses it.
// `workspace` + `lanReachable` mirror the IDE payload: the process being alive
// says nothing about the bind mount it serves from, and whether the surfaces
// are reachable off-host is a fact the operator must see.
const opencodeStatusCache = createStatusCache<{
  running: boolean;
  port: number;
  workspace: ReturnType<typeof getWorkspaceMount>;
  lanReachable: boolean;
}>({
  ttlMs: EMBEDDED_STATUS_DEFAULT_TTL_MS,
  load: async () => {
    let running = false;
    try {
      running = await opencodeRunning();
    } catch {
      running = false;
    }
    return {
      running,
      port: EMBED_PROXY_PORT,
      workspace: getWorkspaceMount(),
      lanReachable: isLanReachableHost(process.env.WSD_EMBEDDED_PUBLISH_HOST),
    };
  },
});

/** Drop the cached probe — call after restarting/updating opencode web. */
export function invalidateOpencodeStatusCache(): void {
  opencodeStatusCache.invalidate();
}

app.get('/api/opencode/status', async (req, res) => {
  try {
    const fresh = req.query?.fresh === '1' || req.query?.fresh === 'true';
    res.json(forCaller(await opencodeStatusCache.get({ fresh }), req));
  } catch (err: any) {
    // Unreachable in theory (the load never rejects) — but a hard 500 on a
    // status poll is the one shape the client cannot recover from, so degrade
    // honestly instead.
    res.json(
      forCaller(
        {
          running: false,
          port: EMBED_PROXY_PORT,
          workspace: getWorkspaceMount(),
          lanReachable: isLanReachableHost(process.env.WSD_EMBEDDED_PUBLISH_HOST),
        },
        req,
      ),
    );
  }
});


// ── Embedded-surface proxy session ─────────────────────────────────
// code-server and opencode web are unauthenticated root code-execution
// surfaces bound to 127.0.0.1 in-container, reachable only through the proxy
// (services/embed-proxy.ts, WSD_EMBED_PROXY_PORT). An iframe `src` cannot carry
// the session's Authorization header, so this route hands the browser a
// purpose-scoped credential as an HttpOnly cookie. `scope:'embed'` makes
// verifyToken reject it, so the cookie is useless as a dashboard session.
//
// Cookies ignore ports, so the cookie set on :3000 is what :4097 receives —
// that is what makes the surfaces work over the LAN through one listener.
//
// The credential is minted REPEATEDLY on purpose (the two tool pages + the
// hidden warm-ups all exchange before they mount), so the audit is written only
// when a genuinely NEW credential is created — a refresh of a live cookie for
// the same user still rolls the TTL forward but stays out of the 100-entry
// security log, which would otherwise be evicted by warm-up traffic alone.
app.post('/api/embed/session', userWriteLimiter, (req: any, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  // Editor+ matches the proxy's own gate: both surfaces execute code in a root
  // container that holds the docker socket, so a viewer must never reach them.
  const secure = embedRequestIsSecure(req);
  if (user.role !== 'admin' && user.role !== 'editor') {
    res.setHeader('Set-Cookie', `${EMBED_COOKIE_NAME}=; ${embedCookieClearOptions(secure)}`);
    return res.status(403).json({ error: 'Editor access required' });
  }
  const token = signEmbedToken(user.id);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const existing = verifyEmbedToken(parseCookies(req.headers.cookie)[EMBED_COOKIE_NAME]);
  const isRefresh = !!existing && existing.id === user.id;
  res.setHeader('Set-Cookie', `${EMBED_COOKIE_NAME}=${token}; ${embedCookieOptions(EMBED_TOKEN_TTL_SEC, secure)}`);
  if (!isRefresh) recordAudit('embed-session', true, req.ip, user.id);
  res.json({ ok: true, port: EMBED_PROXY_PORT, expiresIn: EMBED_TOKEN_TTL_SEC });
});

// ── Agents API ────────────────────────────────────────────────
import {
  listAllAgents,
  getAgent,
  createAgent,
  updateAgent,
  deleteAgent,
  listAgentSessions,
  createAgentSession,
  deleteAgentSession,
  renameAgentSession,
} from './services/agent-store';

const agentWriteLimiter = rateLimit('agent-write', RATE_WINDOW, rateCeil('WSD_RATE_AGENT_WRITE_MAX', 60, 1000));

app.get('/api/agents', (_req, res) => {
  res.json({ agents: listAllAgents() });
});

app.post('/api/agents', agentWriteLimiter, (req, res) => {
  const body = req.body as any;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return res.status(400).json({ error: 'Name is required' });
  try {
    const agent = createAgent({
      name: name.slice(0, 100),
      icon: String(body.icon || '🤖').slice(0, 10),
      description: String(body.description || '').trim().slice(0, 500),
      systemPrompt: String(body.systemPrompt || '').trim().slice(0, 50000),
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      toolsEnabled: typeof body.toolsEnabled === 'boolean' ? body.toolsEnabled : undefined,
      permission: ['none', 'read', 'bash', 'full'].includes(body.permission) ? body.permission : undefined,
    });
    res.json({ agent });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Failed to create agent' });
  }
});

app.put('/api/agents/:id', (req, res) => {
  const body = req.body as any;
  const patch: any = {};
  if (typeof body.name === 'string') patch.name = body.name.trim().slice(0, 100);
  if (typeof body.icon === 'string') patch.icon = body.icon.slice(0, 10);
  if (typeof body.description === 'string') patch.description = body.description.trim().slice(0, 500);
  if (typeof body.systemPrompt === 'string') patch.systemPrompt = body.systemPrompt.trim().slice(0, 50000);
  if (typeof body.provider === 'string') patch.provider = body.provider;
  if (typeof body.model === 'string') patch.model = body.model;
  if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
  if (typeof body.toolsEnabled === 'boolean') patch.toolsEnabled = body.toolsEnabled;
  if (['none', 'read', 'bash', 'full'].includes(body.permission)) patch.permission = body.permission;
  const agent = updateAgent(req.params.id, patch);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json({ agent });
});

app.delete('/api/agents/:id', (req, res) => {
  if (!deleteAgent(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  res.json({ ok: true });
});

app.get('/api/agents/:id/sessions', (req, res) => {
  const agent = getAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json({ sessions: listAgentSessions(req.params.id) });
});

app.post('/api/agents/:id/sessions', agentWriteLimiter, (req, res) => {
  const agent = getAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  try {
    const session = createAgentSession(req.params.id, (req.body as any)?.name);
    res.json({ session });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Failed to create session' });
  }
});

app.delete('/api/agents/:id/sessions/:chatId', (req, res) => {
  if (!deleteAgentSession(req.params.id, req.params.chatId)) {
    return res.status(404).json({ error: 'Session not found' });
  }
  res.json({ ok: true });
});

app.put('/api/agents/:id/sessions/:chatId', (req, res) => {
  const name = (req.body as any)?.name;
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }
  const session = renameAgentSession(req.params.id, req.params.chatId, name.trim());
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json({ session });
});

// ── Projects API ─────────────────────────────────────────────

// List all projects — served from the TTL cache + singleflight wrapper
// (services/projects-cache.ts) so Dashboard polls never fan out to raw Docker
// listContainers + per-project meta/canvas file I/O per request.
app.get('/api/projects', async (_req, res) => {
  try {
    // env stripped: list is viewer-visible for every authenticated user and
    // must never carry container secrets.
    res.json({ projects: publicProjects(await getCachedProjects()) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Disk-usage visibility (read-only): per-project workspace size, snapshot
// archives, data-directory footprint and Docker-level aggregates. Server-side
// TTL cache + singleflight keep the filesystem/Docker scan to one pass.
app.get('/api/storage', async (req: any, res) => {
  try {
    const fresh = req.query?.fresh === '1' || req.query?.fresh === 'true';
    res.json(await getStorageMetrics({ fresh }));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to compute storage metrics' });
  }
});

// ── Trash Bin (./.archive management) ─────────────────────────────
// List archived (deleted-project) workspaces. Read-only, any authenticated role.
app.get('/api/archive', async (req: any, res) => {
  try {
    const fresh = req.query?.fresh === '1' || req.query?.fresh === 'true';
    res.json({ archives: await listArchives(fresh) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list archive' });
  }
});

// Permanently delete a single archive entry (editor+).
app.delete('/api/archive/:entry', requireRole('editor'), rateLimit('strict', RATE_WINDOW, RATE_STRICT_MAX), async (req: any, res) => {
  try {
    await deleteArchive(req.params.entry);
    recordAudit('archive-delete', true, req.ip);
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('archive-delete', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Empty the trash: permanently delete every archive entry (editor+).
app.post('/api/archive/empty', requireRole('editor'), rateLimit('strict', RATE_WINDOW, RATE_STRICT_MAX), async (req: any, res) => {
  try {
    const { emptied, failed } = await emptyTrash();
    recordAudit('archive-empty', failed.length === 0, req.ip);
    // `failed` names the entries that could not be removed (a locked bind-mount
    // directory). Reporting them is the difference between "the trash is empty"
    // and "the trash is empty apart from these N".
    res.json({ emptied, failed });
  } catch (err: any) {
    recordAudit('archive-empty', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Restore an archived project as a NEW live project (editor+).
app.post('/api/archive/:entry/restore', requireRole('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const { name, description, ports } = req.body || {};
    const project = await restoreArchive(req.params.entry, {
      name,
      description,
      ports,
    }, req.user?.id);
    // The restoring user becomes the owner (matches import/duplicate).
    const userId = req.user?.id;
    if (userId) setArchiveOwner(project.slug, userId);
    recordAudit('archive-restore', true, req.ip);
    res.status(201).json({ project: publicProject(project) });
  } catch (err: any) {
    recordAudit('archive-restore', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Create a new project (provisions container + workspace).
// SECURITY: editor+ only. The creator becomes `ownerId` + an admin member, and
// `decideControlAccess` admits the owner to `mode=control` — a root PTY inside
// the app container, which mounts /var/run/docker.sock. Ungated, any viewer
// could self-escalate to host RCE in three steps.
app.post('/api/projects', requireRole('editor'), async (req: any, res) => {
  try {
    const { name, slug, description, image, ports, env, limits } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Project name is required' });
    }
    const project = await createProject({
      name: String(name).trim(),
      slug,
      description,
      image,
      ports,
      env,
      limits: limits && typeof limits === 'object' && !Array.isArray(limits) ? limits : undefined,
    }, req.user?.id);
    // Set owner to the creating user
    const userId = req.user?.id;
    if (userId) {
      updateMeta(project.slug, (meta) => {
        meta.ownerId = userId;
        meta.members = [{ userId, role: 'admin', addedAt: new Date().toISOString() }];
      });
    }
    invalidateStorageCache();
    invalidateProjectsCache();
    res.status(201).json({ project: publicProject(project) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Duplicate an existing project: new project inheriting image/env/ports,
// plus a copy of the source workspace files and developer notes. Requires
// editor+ access (a viewer remains read-only and cannot forge a writable copy).
// SECURITY: the SYSTEM role is checked BEFORE the membership check, because the
// copy's creator becomes `ownerId` + an admin member and `decideControlAccess`
// admits the owner to `mode=control` — a root PTY beside /var/run/docker.sock.
// Deliberately stricter than the membership check alone: a project editor member
// whose system role is `viewer` is refused, so membership never grants ownership.
app.post('/api/projects/:slug/duplicate', requireRole('editor'), requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const { name, slug, description, ports } = req.body || {};
    // Defense-in-depth: mirror validateProjectSpec's port rules (privileged +
    // reserved + dedup) so the route never relies solely on downstream checks.
    // The reserved set comes from reservedMadarPorts() — the same single source
    // validatePortSet uses — so a new Madar service port can never be missing
    // from one of the two lists (a proxy port claimed by a project once made
    // the IDE route stop binding).
    const reserved = new Set(reservedMadarPorts().map((r) => r.port));
    const seen = new Set<number>();
    const cleanPorts =
      Array.isArray(ports)
        ? ports
            .map(Number)
            .filter((n: number) => {
              if (!Number.isInteger(n) || n < 1024 || n > 65535) return false;
              if (reserved.has(n)) return false;
              if (seen.has(n)) return false;
              seen.add(n);
              return true;
            })
        : undefined;
    const project = await duplicateProject(req.params.slug, {
      name,
      slug,
      description: description !== undefined ? String(description) : undefined,
      ports: cleanPorts,
    }, req.user?.id);
    // The duplicating user becomes the owner of the copy.
    const userId = req.user?.id;
    if (userId) {
      updateMeta(project.slug, (meta) => {
        meta.ownerId = userId;
        meta.members = [{ userId, role: 'admin', addedAt: new Date().toISOString() }];
      });
    }
    invalidateStorageCache();
    invalidateProjectsCache();
    res.status(201).json({ project: publicProject(project) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Export a project as a downloadable snapshot: tar.gz of workspace + notes +
// meta (name / description / image / ports / env). Editor+ access — a viewer
// is read-only and cannot strip data out of the server.
app.get('/api/projects/:slug/export', requireProjectAccess('editor'), (req: any, res) => {
  let snapshot;
  try {
    snapshot = exportProjectSnapshot(req.params.slug);
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({ error: err.message });
  }
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${snapshot.filename}"`);
  snapshot.stream.on('error', (err: any) => {
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.destroy(err);
  });
  snapshot.stream.pipe(res);
  recordAudit('snapshot-export', true, req.ip);
  recordActivity(req.params.slug, 'exported', { userId: req.user?.id });
});

// Download the project's workspace as a ZIP archive (editor+ — data leaves
// the server). Same permissiveness as snapshot export; files only, meta is
// NOT baked in (that's what snapshots/tar.gz are for).
app.get('/api/projects/:slug/zip', requireProjectAccess('editor'), (req: any, res) => {
  let zip;
  try {
    zip = exportProjectZip(req.params.slug);
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({ error: err.message });
  }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zip.filename}"`);
  zip.stream.on('error', (err: any) => {
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.destroy(err);
  });
  zip.stream.pipe(res);
  recordAudit('project-zip', true, req.ip);
});

// Restore a snapshot upload as a NEW project (never overwrites an existing one).
// Editor+ since it creates a project from arbitrary binary input.
app.post('/api/projects/import', requireRole('editor'), upload.single('file'), async (req: any, res) => {
  if (!req.file) return res.status(400).json({ error: 'Please attach a snapshot file (.tar.gz)' });
  try {
    const project = await importProjectSnapshot(req.file.path, req.user?.id);
    // The restoring user becomes the owner of the recreated copy.
    const userId = req.user?.id;
    if (userId) {
      updateMeta(project.slug, (meta) => {
        meta.ownerId = userId;
        meta.members = [{ userId, role: 'admin', addedAt: new Date().toISOString() }];
      });
    }
    invalidateStorageCache();
    invalidateProjectsCache();
    recordAudit('snapshot-import', true, req.ip);
    recordActivity(project.slug, 'imported', { userId: req.user?.id });
    res.status(201).json({ project: publicProject(project) });
  } catch (err: any) {
    recordAudit('snapshot-import', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  } finally {
    if (req.file?.path) {
      try {
        fs.rmSync(req.file.path, { force: true });
      } catch {
        /* temp upload cleanup is best-effort */
      }
    }
  }
});

// Get single project
app.get('/api/projects/:slug', requireProjectAccess('viewer'), async (req, res) => {
  try {
    const project = await getProject(req.params.slug);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json({ project: publicProject(project) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Project activity feed ("من قام بماذا ومتى") — viewer+, paginated, newest-first.
app.get('/api/projects/:slug/activity', requireProjectAccess('viewer'), async (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    const rawLimit = req.query.limit;
    const rawOffset = req.query.offset;
    // Absent / empty / junk params fall to the defaults (Number('') is 0, and
    // a 0 limit would otherwise clamp to 1 row via listActivity's floor).
    const limit = Number(rawLimit) || 50;
    const offset = Number(rawOffset) || 0;
    res.json(listActivity(req.params.slug, { limit, offset }));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Project notes (ideas / bugs / goals) — read + full-document save
app.get('/api/projects/:slug/notes', requireProjectAccess('viewer'), (req, res) => {
  try {
    res.json(notes.loadNotes(req.params.slug));
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});
app.put('/api/projects/:slug/notes', requireProjectAccess('editor'), (req: any, res) => {
  try {
    const doc = notes.saveNotes(req.params.slug, req.body);
    const count = Array.isArray(doc?.items) ? doc.items.length : 0;
    recordActivity(req.params.slug, 'notes_saved', { userId: req.user?.id, details: { count } });
    res.json(doc);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/projects/:slug/tags', requireProjectAccess('editor'), (req: any, res) => {
  try {
    const { tags } = req.body || {};
    if (!Array.isArray(tags)) throw new HttpError(400, 'Tags must be an array of strings');
    if (tags.length > 20) throw new HttpError(400, 'Too many tags (max 20)');

    const sanitized = tags
      .map((t) => String(t || '').trim())
      .filter((t) => t.length > 0 && t.length <= 30)
      .filter((t, i, a) => a.indexOf(t) === i);

    updateMeta(req.params.slug, (meta) => {
      meta.tags = sanitized;
    });
    recordAudit('project-tags', true, req.ip);
    recordActivity(req.params.slug, 'tags_updated', { userId: req.user?.id, details: { tags: sanitized } });
    res.json({ tags: sanitized });
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ── Project canvas (visual planning) — read + full-document save ────────
app.get('/api/projects/:slug/canvas', requireProjectAccess('viewer'), (req, res) => {
  try {
    res.json(canvas.loadCanvas(req.params.slug));
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});
app.put('/api/projects/:slug/canvas', requireProjectAccess('editor'), (req: any, res) => {
  try {
    const doc = canvas.saveCanvas(req.params.slug, req.body);
    recordAudit('canvas-save', true, req.ip);
    recordActivity(req.params.slug, 'canvas_saved', {
      userId: req.user?.id,
      details: {
        nodes: Array.isArray(doc?.nodes) ? doc.nodes.length : 0,
        edges: Array.isArray(doc?.edges) ? doc.edges.length : 0,
      },
    });
    invalidateProjectsCache();
    // Live-sync nudge: every open board for this project refetches (debounced
    // on the client). Covers all writers — user edits, agent aggregation and
    // snapshot imports all funnel through this route.
    notifyCanvasUpdate(req.params.slug, {
      updatedAt: doc?.updatedAt ?? null,
      by: req.user?.id,
      nodes: Array.isArray(doc?.nodes) ? doc.nodes.length : 0,
      edges: Array.isArray(doc?.edges) ? doc.edges.length : 0,
    });
    res.json(doc);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Live-sync differential writes: small op batches applied atomically server-
// side and mirrored to the canvas room, so two open boards merge each other's
// moves without overwriting (a full PUT would still exist for agents/imports).
app.post('/api/projects/:slug/canvas/ops', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    const { canvas: doc, ops } = canvas.applyCanvasOps(req.params.slug, req.body?.ops);
    recordAudit('canvas-save', true, req.ip);
    recordActivity(req.params.slug, 'canvas_saved', {
      userId: req.user?.id,
      details: {
        nodes: doc.nodes.length,
        edges: doc.edges.length,
      },
    });
    invalidateProjectsCache();
    res.json({ ok: true, updatedAt: doc.updatedAt });
    notifyCanvasOps(req.params.slug, ops, req.user?.id);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── File reviews (comment threads pinned to workspace paths) ────────────
// Like notes/canvas: authored content stored under data/projects/<slug>/,
// viewer+ reads write through the userWriteLimiter for editor+ mutations.
app.get('/api/projects/:slug/reviews', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    res.json(reviews.listReviews(req.params.slug));
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/reviews', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    const thread = reviews.createThread(req.params.slug, req.body || {}, req.user);
    res.status(201).json({ thread });
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/reviews/:threadId/comments', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    const thread = reviews.addComment(req.params.slug, req.params.threadId, req.body || {}, req.user);
    res.json({ thread });
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

app.patch('/api/projects/:slug/reviews/:threadId/status', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    const thread = reviews.setThreadStatus(req.params.slug, req.params.threadId, req.body?.status, req.user);
    res.json({ thread });
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

app.delete('/api/projects/:slug/reviews/:threadId', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    const thread = reviews.getThread(req.params.slug, req.params.threadId);
    if (!thread) return res.status(404).json({ error: 'Review thread not found' });
    if (!reviews.canDeleteReview(req.user, thread.createdBy, req.params.slug)) {
      return res.status(403).json({ error: 'Only the thread author or a project admin can delete this thread' });
    }
    reviews.deleteThread(req.params.slug, req.params.threadId, req.user);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

app.delete('/api/projects/:slug/reviews/:threadId/comments/:commentId', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) return res.status(404).json({ error: 'Project not found' });
    const thread = reviews.getThread(req.params.slug, req.params.threadId);
    if (!thread) return res.status(404).json({ error: 'Review thread not found' });
    const comment = thread.comments.find((c: any) => c.id === req.params.commentId);
    if (!comment) return res.status(404).json({ error: 'Comment not found' });
    if (!reviews.canDeleteReview(req.user, comment.userId, req.params.slug)) {
      return res.status(403).json({ error: 'Only the comment author or a project admin can delete this comment' });
    }
    const next = reviews.deleteComment(req.params.slug, req.params.threadId, req.params.commentId, req.user);
    res.json({ thread: next });
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ── Snapshot automation (scheduled server-side backups) ──────────────
// Sophisticated copy of the manual export/import flow: captures tar.gz
// archives on a per-project schedule, stores them next to the meta store and
// exposes list / config / capture-now / download / delete / restore.

// List stored snapshots (viewer+ — read-only filenames/sizes/timestamps).
app.get('/api/projects/:slug/snapshots', requireProjectAccess('viewer'), (req, res) => {
  try {
    res.json(snapAuto.listSnapshots(req.params.slug));
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Read a project's schedule (viewer+).
app.get('/api/projects/:slug/snapshots/config', requireProjectAccess('viewer'), (req, res) => {
  try {
    res.json(snapAuto.snapshotConfig(req.params.slug));
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Update a project's schedule (partial merge: enabled / intervalMin / keep).
app.put('/api/projects/:slug/snapshots/config', requireProjectAccess('editor'), (req: any, res) => {
  try {
    const cfg = snapAuto.setSnapshotConfig(req.params.slug, (req.body as any) || {});
    recordAudit('snapshot-config-change', true, req.ip);
    recordActivity(req.params.slug, 'snapshot_config', {
      userId: req.user?.id,
      details: {
        intervalMin: cfg.intervalMin,
        keep: cfg.keep,
      },
    });
    if (cfg.enabled) snapAuto.scheduleSnapshotSweep();
    res.json(cfg);
  } catch (err: any) {
    recordAudit('snapshot-config-change', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Capture a stored snapshot now.
app.post('/api/projects/:slug/snapshots', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const snapshot = await snapAuto.captureSnapshot(req.params.slug, req.user?.id);
    recordAudit('snapshot-save', true, req.ip);
    res.status(201).json({ snapshot });
  } catch (err: any) {
    recordAudit('snapshot-save', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Download a stored snapshot archive (editor+ — data leaves the server).
app.get('/api/projects/:slug/snapshots/:file', requireProjectAccess('editor'), (req, res) => {
  let stream;
  try {
    stream = snapAuto.downloadSnapshot(req.params.slug, req.params.file);
  } catch (err: any) {
    return res.status(err.statusCode || 400).json({ error: err.message });
  }
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.file}"`);
  stream.on('error', (err: any) => {
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.destroy(err);
  });
  stream.pipe(res);
  recordAudit('snapshot-download', true, req.ip);
});

// Delete a stored snapshot archive.
app.delete('/api/projects/:slug/snapshots/:file', requireProjectAccess('editor'), (req: any, res) => {
  try {
    snapAuto.deleteSnapshot(req.params.slug, req.params.file);
    recordAudit('snapshot-delete', true, req.ip);
    recordActivity(req.params.slug, 'snapshot_deleted', { userId: req.user?.id, details: { file: req.params.file } });
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('snapshot-delete', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Restore a stored snapshot as a NEW project (never overwrites an existing one).
// SECURITY: editor+ only — a restore grants the same ownership as duplicate (the
// caller becomes `ownerId` + an admin member of the restored project), and
// `decideControlAccess` admits the owner to `mode=control`, a root PTY beside
// /var/run/docker.sock. The system role is checked BEFORE membership, so a
// viewer account that is a project editor can never restore its way to ownership.
app.post('/api/projects/:slug/snapshots/:file/restore', requireRole('editor'), requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await snapAuto.restoreStoredSnapshot(req.params.slug, req.params.file, req.user?.id);
    const userId = req.user?.id;
    if (userId) {
      updateMeta(project.slug, (meta) => {
        meta.ownerId = userId;
        meta.members = [{ userId, role: 'admin', addedAt: new Date().toISOString() }];
      });
    }
    invalidateStorageCache();
    invalidateProjectsCache();
    recordAudit('snapshot-restore', true, req.ip);
    recordActivity(project.slug, 'restored', { userId: req.user?.id });
    res.status(201).json({ project: publicProject(project) });
  } catch (err: any) {
    recordAudit('snapshot-restore', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ── Project intelligence digests (scheduled AI summaries) ────────────
// AI-generated project digest: a periodic (or manual) summary of goals, notes,
// activity and recent changes. Viewer+ reads; editor+ writes. requireProjectAccess
// folds :slug once before the gate, so every call below names the canonical
// project. The config route is registered BEFORE the generic :id route so
// "config" is never captured as a digest id.

// List stored digests (newest-first).
app.get('/api/projects/:slug/digests', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    // 404 parity with the snapshots config route: a canonical-but-absent
    // project must not answer 200 with an empty history.
    if (readMeta(req.params.slug).state === 'absent') {
      return res.status(404).json({ error: 'Project not found' });
    }
    res.json(digest.listDigests(req.params.slug));
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Read a project's digest schedule (viewer+).
app.get('/api/projects/:slug/digests/config', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    if (readMeta(req.params.slug).state === 'absent') {
      return res.status(404).json({ error: 'Project not found' });
    }
    res.json(digest.getDigestConfig(req.params.slug));
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Update a project's digest schedule (partial merge: enabled / intervalMin).
app.put('/api/projects/:slug/digests/config', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    const cfg = digest.setDigestConfig(req.params.slug, (req.body as any) || {}, req.user?.id);
    recordAudit('digest-config-change', true, req.ip, undefined, {
      enabled: cfg.enabled ? 1 : 0,
      intervalMin: cfg.intervalMin,
    });
    res.json(cfg);
  } catch (err: any) {
    recordAudit('digest-config-change', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Generate a digest now. `startDigest` runs the preflight gates synchronously
// (404/409/429/503) and returns the fresh `running` entry; generation continues
// in the background. An engine failure is recorded on the entry (never a 500).
app.post('/api/projects/:slug/digests', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    const entry = digest.startDigest(req.params.slug, { trigger: 'manual', userId: req.user?.id });
    recordAudit('digest-generate', true, req.ip, undefined, { id: entry.id });
    res.status(201).json({ digest: { id: entry.id, status: entry.status } });
  } catch (err: any) {
    recordAudit('digest-generate', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// One stored digest by id (viewer+).
app.get('/api/projects/:slug/digests/:id', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    const entry = digest.getDigest(req.params.slug, req.params.id);
    if (!entry) return res.status(404).json({ error: 'Digest not found' });
    res.json(entry);
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Delete one stored digest.
app.delete('/api/projects/:slug/digests/:id', requireProjectAccess('editor'), (req: any, res) => {
  try {
    if (!digest.deleteDigest(req.params.slug, req.params.id, req.user?.id)) {
      return res.status(404).json({ error: 'Digest not found' });
    }
    recordAudit('digest-delete', true, req.ip, undefined, { id: req.params.id });
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('digest-delete', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ── Planning suggestions (rule-based canvas/notes recommendations) ──────
// The rule engine turns the live canvas + notes into concrete, accept/reject
// suggestions ("this open goal has no task cards", "this bug is 20 days old").
// Viewer+ reads; editor+ dismisses/accepts. requireProjectAccess folds :slug
// once before the gate, so every call below names the canonical project. The
// list is recomputed on every GET (only dismissals are persisted), so there is
// no refresh route. An accept names ONLY a key — the written payload is
// server-computed.

// List the current suggestions (recomputed from canvas/notes, dismissals applied).
app.get('/api/projects/:slug/suggestions', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    // 404 parity with snapshots/digests: a canonical-but-absent project must
    // not answer 200 with an empty list.
    if (readMeta(req.params.slug).state === 'absent') {
      return res.status(404).json({ error: 'Project not found' });
    }
    res.json(suggest.getSuggestions(req.params.slug));
  } catch (err: any) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Dismiss one suggestion by key so it never re-suggests. A key matching no
// current suggestion is a 404 (symmetric with accept) — not an accepted no-op.
app.post('/api/projects/:slug/suggestions/dismiss', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (readMeta(req.params.slug).state === 'absent') {
      return res.status(404).json({ error: 'Project not found' });
    }
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) return res.status(400).json({ error: 'key is required' });
    suggest.dismissSuggestion(req.params.slug, key);
    recordAudit('suggestion-dismiss', true, req.ip, undefined, { slug: req.params.slug });
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('suggestion-dismiss', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Accept one suggestion by key: land its server-computed payload as a note or
// a canvas card, then dismiss the key. Unknown key → 404; junk body → 400.
app.post('/api/projects/:slug/suggestions/accept', requireProjectAccess('editor'), userWriteLimiter, (req: any, res) => {
  try {
    if (readMeta(req.params.slug).state === 'absent') {
      return res.status(404).json({ error: 'Project not found' });
    }
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) return res.status(400).json({ error: 'key is required' });
    const out = suggest.acceptSuggestion(req.params.slug, key, req.user?.id);
    recordAudit('suggestion-accept', true, req.ip, undefined, {
      slug: req.params.slug,
      target: out.landed.target,
    });
    res.json(out);
  } catch (err: any) {
    recordAudit('suggestion-accept', false, req.ip);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ── Project membership ────────────────────────────────────────

// List members
app.get('/api/projects/:slug/members', requireProjectAccess('viewer'), async (req: any, res) => {
  try {
    const meta = loadMeta(req.params.slug);
    if (!meta) return res.status(404).json({ error: 'Project not found' });
    const members = memberList(meta);
    // Enrich with usernames
    const enriched = members.map((m) => {
      const info = getUserInfo(m.userId);
      return { ...m, username: info?.username || 'unknown', displayName: info?.profile?.displayName, avatarExt: info?.profile?.avatarExt };
    });
    res.json({ members: enriched });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Add member — project admins + system admins only (the middleware also
// canonicalizes req.params.slug before the handler, so the meta store and the
// channel sync below name the same project the gate decided on).
app.post('/api/projects/:slug/members', requireProjectAccess('viewer'), async (req: any, res) => {
  try {
    const slug = req.params.slug;
    const { userId, role } = req.body || {};
    if (!canManageProjectTeamAccess(req.user.id, req.user.role, slug, req.user.permissions)) {
      return res.status(403).json({ error: 'Not authorized to manage this project team' });
    }
    if (!userId || !String(userId).trim()) {
      return res.status(400).json({ error: 'userId is required' });
    }
    const memberRole = ['admin', 'editor', 'viewer'].includes(role) ? role : 'viewer';
    const meta = loadMeta(slug);
    const hasProjectAdminAccess = req.user.role === 'admin' ||
      meta?.ownerId === req.user.id ||
      memberList(meta || {}).some((member) => member.userId === req.user.id && member.role === 'admin');
    if (memberRole === 'admin' && !hasProjectAdminAccess) {
      return res.status(403).json({ error: 'Only project admins can assign the admin role' });
    }
    if (memberRole === 'editor' && userId === req.user.id && req.user.permissions?.projectWrite !== true && !hasProjectAdminAccess) {
      return res.status(403).json({ error: 'Cannot grant yourself project write access' });
    }

    // Validate user exists
    const targetUser = getUserInfo(userId);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    const callerId = req.user?.id;
    if (readMeta(slug).state === 'absent') {
      return res.status(404).json({ error: 'Project not found' });
    }
    const outcome = { roleChanged: false };
    // Read-modify-write through the per-slug queue: a whole-document write built
    // from an earlier loadMeta() would drop anything another writer persisted in
    // between (ports, limits, tags, snapshot config).
    updateMeta(slug, (meta) => {
      // Refuses a corrupt `members` field instead of crashing on .find/.push.
      const members = writableMemberList(meta);
      const existing = members.find((m) => m.userId === userId);
      if (existing) {
        existing.role = memberRole;
        outcome.roleChanged = true;
      } else {
        members.push({ userId, role: memberRole, addedAt: new Date().toISOString() });
      }
    });
    const action = outcome.roleChanged ? 'member-role-changed' : 'member-added';
    try {
      await addChannelMember(`project:${slug}`, userId, memberRole);
    } catch { /* channel sync is cosmetic, never blocks */ }
    invalidateProjectsCache();
    recordAudit(action, true, req.ip, userId);
    recordActivity(slug, action === 'member-role-changed' ? 'member_role_changed' : 'member_added', {
      userId: callerId,
      details: { targetUserId: userId, username: targetUser.username, role: memberRole },
    });
    res.json({ member: { userId, role: memberRole } });
  } catch (err: any) {
    res.status(err.statusCode || err.status || 500).json({ error: err.message });
  }
});

// Remove member — viewer+ (a member may always remove THEMSELVES); the handler
// keeps the self/admin/owner checks.
app.delete('/api/projects/:slug/members/:userId', requireProjectAccess('viewer'), async (req: any, res) => {
  try {
    const slug = req.params.slug;
    const targetUserId = req.params.userId;
    const callerId = req.user?.id;
    const callerRole = req.user?.role;
    const meta = loadMeta(slug);
    if (!meta) return res.status(404).json({ error: 'Project not found' });

    const canManageTeam = canManageProjectTeamAccess(callerId, callerRole || 'viewer', slug, req.user?.permissions);

    // Users can remove themselves; otherwise must be admin
    if (callerId !== targetUserId && !canManageTeam) {
      return res.status(403).json({ error: 'Not authorized to remove this member' });
    }

    // Can't remove the owner
    if (targetUserId === meta.ownerId) {
      return res.status(400).json({ error: 'Cannot remove the project owner' });
    }

    // updateMeta (not saveMeta): the member list is one field of a shared
    // document, so a concurrent writer's ports/limits/tags must survive.
    const removed = updateMeta(slug, (m) => {
      const members = writableMemberList(m);
      const before = members.length;
      m.members = members.filter((x) => x.userId !== targetUserId);
      if (m.members.length === before) {
        throw Object.assign(new Error('Member not found'), { statusCode: 404 });
      }
    });
    if (!removed) return res.status(404).json({ error: 'Project not found' });
    try {
      await removeChannelMember(`project:${slug}`, targetUserId);
    } catch { /* channel sync is cosmetic, never blocks */ }
    invalidateProjectsCache();
    recordAudit('member-removed', true, req.ip, targetUserId);
    const targetUser = getUserInfo(targetUserId);
    recordActivity(slug, 'member_removed', {
      userId: callerId,
      details: { targetUserId, username: targetUser?.username || targetUserId },
    });
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || err.status || 500).json({ error: err.message });
  }
});

// Transfer ownership — a sudo op: the acting owner/admin must re-confirm their
// account password (rate-limited via authLimiter) exactly like a role change,
// so a stolen/forgotten session can't silently hand a project away.
app.post('/api/projects/:slug/transfer-owner', userWriteLimiter, authLimiter, async (req: any, res) => {
  try {
    // Canonicalize ONCE, before the gate, and reuse that one value for the
    // authorization check, the meta load/write and the channel sync — the gate
    // must decide about the exact value it acts on (a near-miss used to miss
    // the meta store, fall through to the legacy no-membership path and still
    // resolve the real project later). Non-canonical folds to '' → 404.
    const slug = canonicalProjectSlug(String(req.params.slug || '').trim());
    if (!slug) return res.status(404).json({ error: 'Project not found' });
    const meta = loadMeta(slug);
    if (!meta) return res.status(404).json({ error: 'Project not found' });

    const { userId, accountPassword } = req.body || {};
    const callerId = req.user?.id;
    const callerRole = req.user?.role;
    const isAdminMember =
      meta.ownerId === callerId || memberList(meta).some((m) => m.userId === callerId && m.role === 'admin');
    if (callerRole !== 'admin' && !isAdminMember) {
      return res.status(403).json({ error: 'Only the owner or a project/system admin can transfer ownership' });
    }

    if (!userId || !String(userId).trim()) {
      return res.status(400).json({ error: 'userId is required' });
    }

    const targetUser = getUserInfo(userId);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Transferring to the current owner is a meaningless rewrite (would just
    // shuffle member rows) — surface it instead of silently succeeding.
    if (userId === meta.ownerId) {
      return res.status(400).json({ error: 'User is already the project owner' });
    }

    if (!accountPassword || !String(accountPassword).length) {
      return res.status(400).json({ error: 'Account password is required to transfer ownership.' });
    }
    if (!(await verifyAccountPassword(String(accountPassword), callerId))) {
      recordAudit('ownership-transferred-failed', false, req.ip, callerId);
      return res.status(401).json({ error: 'Account password is incorrect.' });
    }

    const now = new Date().toISOString();
    // Deterministic ownership: BOTH the old and new owner stay explicit admin
    // members in meta — a legacy project with no members row for the old owner
    // must never lose silent access the moment the ownership moves.
    const previousOwner = meta.ownerId;
    // Re-load + mutate under the per-slug lock: the password verification above
    // is an await, so writing the pre-await loaded doc back could clobber a
    // concurrent member change made while the password check was running.
    updateMeta(slug, (m) => {
      const members = writableMemberList(m);
      const ensureAdmin = (ownerId: string) => {
        const existing = members.find((mm) => mm.userId === ownerId);
        if (existing) existing.role = 'admin';
        else members.push({ userId: ownerId, role: 'admin', addedAt: now });
      };
      if (m.ownerId) ensureAdmin(m.ownerId);
      ensureAdmin(userId);
      m.ownerId = userId;
    });
    invalidateProjectsCache();
    recordAudit('ownership-transferred', true, req.ip, userId);
    recordActivity(slug, 'ownership_transferred', {
      userId: callerId,
      details: { targetUserId: userId, username: targetUser.username, previousOwnerId: previousOwner },
    });

    // Best-effort project-channel sync: the new owner gains an admin
    // membership in the auto-channel and the old owner's listed role becomes
    // admin. Channel access derives live from checkProjectAccess, so a sync
    // failure can never break the transfer — just leave stale listing data.
    try {
      await ensureProjectChannel(slug, meta.name, userId);
      if (previousOwner) await setChannelMemberRole(`project:${slug}`, previousOwner, 'admin');
    } catch { /* fire-and-forget */ }

    res.json({ ok: true, ownerId: userId });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Project presence (who's online)
app.get('/api/projects/:slug/presence', requireProjectAccess('viewer'), (req, res) => {
  const users = getPresence(req.params.slug);
  res.json({ users });
});

// Manually dismiss the crash badge (editor+) — clears meta.crash so the red
// chip/banner goes away without restarting the container.
app.post('/api/projects/:slug/crash-clear', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    if (!loadMeta(req.params.slug)) {
      return res.status(404).json({ error: 'Project not found' });
    }
    await manualClearCrash(req.params.slug, req.user?.id);
    invalidateProjectsCache();
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Start project
app.post('/api/projects/:slug/start', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await startProject(req.params.slug, req.user?.id);
    res.json({ project: publicProject(project) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Stop project
app.post('/api/projects/:slug/stop', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await stopProject(req.params.slug, req.user?.id);
    res.json({ project: publicProject(project) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Remove project — container, meta store AND workspace files from disk.
app.delete('/api/projects/:slug', requireProjectAccess('admin'), rateLimit('strict', RATE_WINDOW, RATE_STRICT_MAX), async (req: any, res) => {
  try {
    await removeProject(req.params.slug, req.user?.id);
    invalidateStorageCache();
    invalidateProjectsCache();
    recordAudit('project-files-deleted', true, req.ip);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ── Notifications / Webhooks (admin) ────────────────────────
// Lifecycle + crash events fire to external URLs. Secrets are masked in
// every response (`hasSecret`); config writes are audited.

app.get('/api/webhooks', requireAdmin, (_req, res) => {
  res.json({ webhooks: listWebhooks().map(toPublic) });
});

app.post('/api/webhooks', requireAdmin, (req: any, res) => {
  try {
    const webhook = createWebhook((req.body as any) || {});
    recordAudit('webhook-config-change', true, req.ip);
    res.status(201).json({ webhook: toPublic(webhook) });
  } catch (err: any) {
    recordAudit('webhook-config-change-failed', false, req.ip);
    res.status(err.statusCode || err.status || 400).json({ error: err.message });
  }
});

app.put('/api/webhooks/:id', requireAdmin, (req: any, res) => {
  try {
    const webhook = updateWebhook(String(req.params.id), (req.body as any) || {});
    if (!webhook) return res.status(404).json({ error: 'Webhook not found' });
    recordAudit('webhook-config-change', true, req.ip);
    res.json({ webhook: toPublic(webhook) });
  } catch (err: any) {
    recordAudit('webhook-config-change-failed', false, req.ip);
    res.status(err.statusCode || err.status || 400).json({ error: err.message });
  }
});

app.delete('/api/webhooks/:id', requireAdmin, (req: any, res) => {
  try {
    const ok = deleteWebhook(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Webhook not found' });
    recordAudit('webhook-config-change', true, req.ip);
    res.json({ ok: true });
  } catch (err: any) {
    recordAudit('webhook-config-change-failed', false, req.ip);
    res.status(err.statusCode || err.status || 400).json({ error: err.message });
  }
});

// Manual "Test" — awaited so the admin sees a real success/failure. Accepts a
// saved webhook id OR a raw URL (pre-validate a Slack hook before saving).
app.post('/api/webhooks/test', requireAdmin, rateLimit('strict', RATE_WINDOW, RATE_STRICT_MAX), async (req: any, res) => {
  try {
    const { id, url } = (req.body as any) || {};
    let webhook: { url: string; secret?: string } | null = null;
    if (id) {
      webhook = getWebhook(String(id));
      if (!webhook) return res.status(404).json({ error: 'Webhook not found' });
    } else if (url) {
      webhook = { url: String(url) };
    }
    if (!webhook) return res.status(400).json({ error: 'Provide a webhook id or URL to test' });
    const result = await sendWebhook(webhook, {
      event: 'test',
      at: new Date().toISOString(),
      project: 'Madar — webhook test',
    });
    if (!result.ok) {
      return res.status(result.status || 502).json(result.error ? { ...result, error: result.error } : result);
    }
    recordAudit('webhook-send', true, req.ip);
    res.json(result);
  } catch (err: any) {
    res.status(err.statusCode || err.status || 400).json({ error: err.message });
  }
});

// Open a project in opencode (ensures registration + a session exists) so the
// opencode page's project picker can land the user on the right workspace.
// EDITOR access is required, not viewer: ensureOpencodeSession() seeds the
// workspace (git init + .git/opencode), so a viewer must not be able to
// materialise a git repo in a project they cannot write to. NOTE:
// requireProjectAccess() is param-based (req.params.slug) but this route
// carries the slug in the BODY, so we gate explicitly — the middleware would
// 400 everyone.
//
// The raw body value is folded to its canonical form BEFORE the gate and that
// ONE string is then used for the gate, the lookup, the seeding and the
// returned directory. Gating on the raw value was a hole: checkProjectAccess
// reads meta.json for the exact slug, so a near-miss ("my-project!") found no
// meta, tripped the legacy "no membership data ⇒ editor-level" fallback, and
// was then canonicalised to the REAL project by getProject() — the gate was
// decorative and a viewer walked straight through it.
app.post('/api/opencode/open', userWriteLimiter, async (req: any, res) => {
  // Hoisted so the catch branch can name the project it was working on.
  let slug = '';
  try {
    const rawSlug = String(req.body?.slug || '');
    if (!rawSlug) {
      recordAudit('opencode-open-failed', false, req.ip, req.user?.id);
      return res.status(400).json({ error: 'Project slug required' });
    }
    slug = canonicalProjectSlug(rawSlug);
    // A value that folds to nothing (whitespace, junk) is not a project identity
    // at all, so it is answered BEFORE the gate: checkProjectAccess refuses an
    // empty slug (correctly — it cannot authorize nothing), but reporting 403
    // there would blame authorization for a value that never named a resource and
    // would mask the documented malformed-vs-missing contract (404, not 400).
    if (!slug) {
      recordAudit('opencode-open-failed', false, req.ip, req.user?.id, { slug: rawSlug });
      return res.status(404).json({ error: 'Project not found' });
    }
    const { allowed } = checkProjectAccess(req.user.id, req.user.role, slug, 'editor', req.user.permissions);
    if (!allowed) {
      recordAudit('opencode-open-failed', false, req.ip, req.user?.id, { slug });
      return res.status(403).json({ error: 'Access denied to this project' });
    }
    const info = await getProject(slug);
    if (!info) {
// Reached by a well-formed-but-unknown slug - getProject() swallows
      // validateProjectSlug's throw, so a value that slipped past canonicalization
      // lands here instead of 500ing.
      recordAudit('opencode-open-failed', false, req.ip, req.user?.id, { slug });
      return res.status(404).json({ error: 'Project not found' });
    }
    ensureOpencodeSession(slug);
    recordAudit('opencode-open', true, req.ip, req.user?.id, { slug });
    res.json({ ok: true, directory: path.join(WORKSPACES_ROOT, slug) });
  } catch (err: any) {
    recordAudit('opencode-open-failed', false, req.ip, req.user?.id, slug ? { slug } : undefined);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ── Opencode Studio: subagents / skills / config CRUD ───────────────────
// Admin-only surface (roster files are read by every project's agent runs and
// the config feeds the provider wiring — a non-admin must never be able to
// tamper with them). Audited with ip/userId on every write; the old
// /update route is gone — updates flow through the unified /api/updates.

app.get('/api/opencode-studio/agents', requireAdmin, (_req, res) => {
  res.json({ agents: studio.listAgents() });
});

app.get('/api/opencode-studio/agents/:name', requireAdmin, (req: any, res) => {
  try {
    res.json(studio.getAgent(String(req.params.name)));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.post('/api/opencode-studio/agents/:name', requireAdmin, (req: any, res) => {
  try {
    const content = String(req.body?.content ?? '');
    if (!content.trim()) return res.status(400).json({ error: 'Agent content is required' });
    studio.saveAgent(String(req.params.name), content);
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.delete('/api/opencode-studio/agents/:name', requireAdmin, (req: any, res) => {
  try {
    studio.deleteAgent(String(req.params.name));
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.get('/api/opencode-studio/skills', requireAdmin, (_req, res) => {
  res.json({ skills: studio.listSkills() });
});

app.get('/api/opencode-studio/skills/:name', requireAdmin, (req: any, res) => {
  try {
    res.json(studio.getSkill(String(req.params.name)));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.post('/api/opencode-studio/skills/:name', requireAdmin, (req: any, res) => {
  try {
    const content = String(req.body?.content ?? '');
    if (!content.trim()) return res.status(400).json({ error: 'Skill content is required' });
    studio.saveSkill(String(req.params.name), content);
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.delete('/api/opencode-studio/skills/:name', requireAdmin, (req: any, res) => {
  try {
    studio.deleteSkill(String(req.params.name));
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.get('/api/opencode-studio/commands', requireAdmin, (_req, res) => {
  res.json({ commands: studio.listCommands() });
});

app.get('/api/opencode-studio/commands/:name', requireAdmin, (req: any, res) => {
  try {
    res.json(studio.getCommand(String(req.params.name)));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.post('/api/opencode-studio/commands/:name', requireAdmin, (req: any, res) => {
  try {
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    studio.saveCommand(String(req.params.name), content);
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.delete('/api/opencode-studio/commands/:name', requireAdmin, (req: any, res) => {
  try {
    studio.deleteCommand(String(req.params.name));
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.get('/api/opencode-studio/config', requireAdmin, (_req, res) => {
  res.json(studio.getConfig());
});

app.put('/api/opencode-studio/config', requireAdmin, (req: any, res) => {
  try {
    const merged = studio.updateConfig(req.body);
    recordAudit('opencode-studio', true, req.ip, req.user?.id);
    res.json(merged);
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal error' });
  }
});

app.get('/api/opencode-studio/version', requireAdmin, async (_req, res) => {
  try {
    res.json(await studio.getVersionInfo());
  } catch {
    res.status(500).json({ error: 'Internal error' });
  }
});

// ── Unified component updates: opencode + code-server (admin, sudo-gated) ──
// Status/check are read-only (any admin); apply requires the account password
// and is fire-and-forget — 202 the moment the background run starts, 409 when
// another update is already in flight. The Studio opencode button keeps its
// own route; this surface drives the same machinery plus code-server.

const updateCheckLimiter = rateLimit('update-check', RATE_WINDOW, rateCeil('WSD_RATE_UPDATE_CHECK_MAX', 6, 60));
const updateApplyLimiter = rateLimit('update-apply', RATE_WINDOW, RESOLVED_UPDATE_APPLY_MAX);

app.get('/api/updates', requireAdmin, async (_req: any, res) => {
  try {
    res.json(await componentUpdates.getUpdatesStatus());
  } catch {
    res.status(500).json({ error: 'Internal error' });
  }
});

app.get('/api/updates/log', requireAdmin, updateCheckLimiter, (_req: any, res) => {
  try {
    res.json(componentUpdates.readUpdateLog());
  } catch {
    res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/updates/check', requireAdmin, updateCheckLimiter, async (req: any, res) => {
  try {
    res.json(await componentUpdates.checkNow({ ip: req.ip, userId: req.user?.id }));
  } catch {
    res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/updates/apply', requireAdmin, authLimiter, updateApplyLimiter, async (req: any, res) => {
  try {
    const component = String(req.body?.component ?? '');
    if (!['opencode', 'code-server', 'all'].includes(component)) {
      return res.status(400).json({ error: 'Invalid component' });
    }
    const accountPassword = String(req.body?.accountPassword ?? '');
    if (!accountPassword) {
      return res.status(400).json({ error: 'Account password is required' });
    }
    if (!(await verifyAccountPassword(accountPassword, req.user?.id))) {
      return res.status(401).json({ error: 'Invalid account password' });
    }
    // Synchronous downgrade gate: reject BEFORE the background run starts when
    // the registry's latest is not strictly newer than the installed version
    // (400) — the backend's "not-newer" preflight stays as a second defense
    // layer. An unreachable registry (latest null) → 503: we cannot verify, so
    // we refuse to guess. `all` is exempt — each component gates itself inside
    // the apply.
    //
    // The gate is skipped while ANY update is in flight: a concurrent second
    // apply must reach beginApply's single-flight 409. Probing the live binary
    // mid-run is racy — the new version may already be installed (dpkg done,
    // boot-verify pending), which would make this gate answer a misleading
    // "already up to date" 400 instead of the honest 409.
    if (component !== 'all' && !componentUpdates.isUpdateInProgress()) {
      const verdict = await componentUpdates.downgradeVerdict(component as 'opencode' | 'code-server');
      if (verdict) {
        return res.status(verdict.status).json({ error: verdict.error });
      }
    }
    const started = componentUpdates.beginApply(component as ComponentId, { ip: req.ip, userId: req.user?.id });
    if (!started.started) {
      return res.status(409).json({ error: started.error });
    }
    res.status(202).json({ ok: true, component });
  } catch {
    res.status(500).json({ error: 'Internal error' });
  }
});

// ── Agent delegation (run a roster subagent on a project's workspace) ────
// POST starts a background agent run (returns {id, status:'running'}); the
// run's progress is polled via GET state (live tail) and the finished result
// persists in the per-project history. Launching a delegation requires the
// SYSTEM editor role for EVERY agent, readonly included — the run executes in
// the app container beside docker.sock, so 'readonly' is a label, not an
// access tier — plus project access. Both are enforced BOTH in the route
// (before any meta read or probe — a denied user always gets a uniform 403,
// never a 404/503 that would leak project existence or opencode state) and
// inside startDelegation (authoritative).

app.post('/api/opencode/delegate/:slug', userWriteLimiter, async (req: any, res) => {
  try {
    // Canonicalize ONCE, BEFORE the gate, and reuse that one value for the
    // access check, the store lookup and the service that runs the agent —
    // otherwise the gate decides about a different slug than the one acted on
    // (and a non-canonical value would fall through to the legacy open
    // fallback). No 400 here on purpose: an empty fold is an anti-oracle 403.
    const slug = canonicalProjectSlug(String(req.params.slug || '').trim());
    // SYSTEM-role gate FIRST (L1 anti-oracle), for EVERY capability: a
    // delegated agent executes INSIDE the app container — which mounts
    // /var/run/docker.sock rw and holds data/jwt.secret — so a delegation is
    // the same privilege class as the embedded IDE, and `POST /api/embed/session`
    // already demands editor+. There is no file jail (opencode runs as root with
    // cwd=/workspace), so even an agent with edit AND bash denied can read
    // /app/data/jwt.secret or another project's workspace and hand the text
    // back; 'readonly' therefore stays a UI/audit label, never an access tier.
    // checkProjectAccess alone is satisfied by project membership and by the
    // legacy memberless fallback — neither is a role gate. Runs BEFORE
    // loadMeta/probe so a denied caller can never distinguish 404/503 from 403.
    if (req.user?.role !== 'admin' && req.user?.role !== 'editor') {
      return res.status(403).json({ error: 'Access denied to this project' });
    }
    // Delegation is editor-level by construction: the role gate above already
    // required a system admin/editor (and a system editor is a global editor on
    // every project), so asking for anything less here would describe a
    // decision this route cannot make. The run's capability label is not read
    // here at all — startDelegation classifies the agent itself.
    const { allowed } = checkProjectAccess(req.user.id, req.user.role, slug, 'editor', req.user.permissions);
    if (!allowed) return res.status(403).json({ error: 'Access denied to this project' });
    if (!loadMeta(slug)) return res.status(404).json({ error: 'Project not found' });
    const probe = await probeOpencodeServer();
    if (!probe.ok) return res.status(503).json({ error: 'opencode_offline' });
    const result = await startDelegation(
      slug,
      { agent: req.body?.agent, prompt: req.body?.prompt },
      { id: req.user.id, username: req.user.username, role: req.user.role },
      // CLI fallback is off by default; WSD_DELEGATE_CLI_FALLBACK=1 opts in.
      { allowCliFallback: process.env.WSD_DELEGATE_CLI_FALLBACK === '1', ip: req.ip },
    );
    res.status(201).json(result);
  } catch (err: any) {
    res.status(err.statusCode || err.status || 500).json({ error: err.message });
  }
});

app.get('/api/opencode/delegate/:slug', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    const slug = String(req.params.slug || '').trim();
    if (!loadMeta(slug)) return res.status(404).json({ error: 'Project not found' });
    res.json(getDelegationState(slug));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * L2 viewer-safe delegation view: the full prompt/result stay editor+ (or the
 * task's OWN author — who knows what they typed); everyone else gets the
 * public metadata shape (agent/status/at/duration). The route is already
 * viewer-gated; this is the second, content-level gate.
 */
function delegationView(
  entry: DelegationEntry,
  userId: string,
  role: string,
  slug: string,
  permissions?: { projectWrite: boolean; projectTeam: boolean }
): DelegationEntry | Record<string, unknown> {
  // `role` arrives from req.user (verified by verifyToken) so this cast is
  // safe; typed as UserRole to match checkProjectAccess's signature.
  const editorAccess = checkProjectAccess(userId, role as UserRole, slug, 'editor', permissions).allowed;
  if (editorAccess || (entry.userId && entry.userId === userId)) return entry;
  const { prompt, result, ...publicEntry } = entry;
  void prompt;
  void result;
  return publicEntry;
}

app.get('/api/opencode/delegate/:slug/history', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    const slug = String(req.params.slug || '').trim();
    if (!loadMeta(slug)) return res.status(404).json({ error: 'Project not found' });
    const all = listDelegations(slug);
    // Newest first for the UI, mirroring the activity feed list contract.
    const entries = all.map((e) => delegationView(e, req.user.id, req.user.role, slug, req.user.permissions));
    res.json({ entries: [...entries].reverse(), total: all.length });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.get('/api/opencode/delegate/:slug/history/:id', requireProjectAccess('viewer'), (req: any, res) => {
  try {
    const slug = String(req.params.slug || '').trim();
    if (!loadMeta(slug)) return res.status(404).json({ error: 'Project not found' });
    const entry = getDelegation(slug, String(req.params.id || ''));
    if (!entry) return res.status(404).json({ error: 'Delegation not found' });
    res.json(delegationView(entry, req.user.id, req.user.role, slug, req.user.permissions));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// L6: deletions are the same role class as a launch, so the SYSTEM editor+ bar
// applies here too — before requireProjectAccess, so a caller who is only a
// project member (including the legacy memberless fallback, which grants
// editor level to any authenticated user) can never remove another user's
// delegation history. Same uniform body as the launch gate on purpose: no
// 404/200 difference that would let a viewer probe ids. req.user is guarded
// explicitly (fail-closed) instead of dereferenced.
app.delete(
  '/api/opencode/delegate/:slug/history/:id',
  (req: any, res, next) => {
    if (req.user?.role !== 'admin' && req.user?.role !== 'editor') {
      return res.status(403).json({ error: 'Access denied to this project' });
    }
    next();
  },
  requireProjectAccess('editor'),
  (req: any, res) => {
    try {
      const slug = String(req.params.slug || '').trim();
      if (!loadMeta(slug)) return res.status(404).json({ error: 'Project not found' });
      if (!deleteDelegation(slug, String(req.params.id || ''))) {
        return res.status(404).json({ error: 'Delegation not found' });
      }
      res.json({ ok: true });
    } catch (err: any) {
      res.status(err.statusCode || 500).json({ error: err.message });
    }
  },
);

// Project container logs
app.get('/api/projects/:slug/logs', requireProjectAccess('viewer'), async (req, res) => {
  try {
    const tail = Number(req.query.tail) || 200;
    const logs = await projectLogs(req.params.slug, tail);
    res.json({ logs });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Upload files into an existing project workspace (files only, no archives)
app.post('/api/projects/:slug/upload', requireProjectAccess('editor'), (req, res) => {
  const slug = String(req.params.slug || '').trim();
  // The upload target goes through the SAME containment primitive as the Files
  // tab. A lexical `resolve(base, rel)` + `startsWith` is not containment: a
  // symlink the editor planted inside their own workspace satisfies every
  // lexical rule while the bytes land anywhere the backend user can write.
  let base: string;
  try {
    base = resolveContainedPath(WORKSPACES_ROOT, slug, '', { mustExist: true });
  } catch (err: any) {
    return res.status(err?.statusCode || 400).json({ error: err?.message || 'Invalid project workspace' });
  }

  upload.array('files', 50)(req, res, (err: any) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    const files = (req.files || []) as Express.Multer.File[];
    if (files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    const requested = parseUploadPaths((req.body as any)?.paths);
    const saved: { name: string; path: string }[] = [];
    const refused: string[] = [];
    for (const file of files) {
      const rel = uploadRelativePath(requested[file.originalname] || file.originalname);
      if (!rel) continue;
      let landed = '';
      try {
        // mustExist:false — the (folder-prefixed) target need not exist yet.
        // The primitive proves the deepest existing ancestor is a real,
        // link-free directory inside the workspace before anything is written.
        let target = resolveContainedPath(WORKSPACES_ROOT, slug, rel, { mustExist: false });
        if (fs.existsSync(target)) {
          target = uniqueTargetPath(base, target);
          // The suffixed candidate is a NEW path — prove it too, or a planted
          // link at that exact name would be written through.
          resolveContainedPath(WORKSPACES_ROOT, slug, workspaceRelative(base, target), { mustExist: false });
        }
        // The de-dup above is an `existsSync`, i.e. another check-then-use — so
        // the copy is made with `mode:'create'` (O_CREAT|O_EXCL), which is
        // atomic: a name that appeared since the check fails EEXIST instead of
        // being silently overwritten, and a symlink at that exact name fails
        // instead of being written through. The loop re-picks a free candidate
        // (up to 8 times) so the de-dup feature still works under a race
        // instead of degrading into a refusal.
        for (let attempt = 0; ; attempt += 1) {
          try {
            const out = copyContainedFile(WORKSPACES_ROOT, slug, workspaceRelative(base, target), file.path, {
              mode: 'create',
              mkdirParents: true,
            });
            target = out.path;
            break;
          } catch (err: any) {
            if (attempt < 8 && fs.existsSync(target)) {
              target = uniqueTargetPath(base, target);
              continue;
            }
            throw err;
          }
        }
        landed = workspaceRelative(base, target);
      } catch {
        refused.push(rel);
      } finally {
        try { fs.unlinkSync(file.path); } catch { /* temp file already gone */ }
      }
      if (landed) saved.push({ name: file.originalname, path: landed });
    }
    res.status(201).json({ ok: true, files: saved, ...(refused.length ? { refused } : {}) });
  });
});

// Edit project metadata (name / description)
app.patch('/api/projects/:slug', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await getProject(req.params.slug);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { name, description } = req.body || {};
    updateMeta(project.slug, (meta) => {
      if (typeof name === 'string' && name.trim()) meta.name = name.trim().slice(0, 100);
      if (typeof description === 'string') meta.description = description.trim().slice(0, 2000);
    });
    recordActivity(project.slug, 'updated', { userId: req.user?.id });
    res.json({ project: publicProject(await getProject(project.slug)) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Recreate the container from stored meta (image / ports / env)
app.post('/api/projects/:slug/recreate', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await getProject(req.params.slug);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const recreated = await recreateProject(project.slug, req.user?.id);
    res.json({ project: publicProject(recreated) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Read the project's environment variables (editor+ only). This is the ONLY
// sanctioned read path for env values — the generic project payloads have env
// stripped (publicProject) so secrets never ride along on list/detail calls.
app.get('/api/projects/:slug/env', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await getProject(req.params.slug);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json({ env: project.env || {} });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Set project environment variables (applied on recreate)
app.put('/api/projects/:slug/env', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const project = await getProject(req.params.slug);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const rawEnv = (req.body || {}).env || {};
    const clean: Record<string, string> = {};
    if (typeof rawEnv === 'object' && rawEnv !== null) {
      for (const [k, v] of Object.entries(rawEnv)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
        if (typeof v === 'string' && v.length <= 4000) clean[k] = v;
      }
    }
    updateMeta(project.slug, (meta) => {
      meta.env = clean;
    });
    recordActivity(project.slug, 'env_updated', { userId: req.user?.id, details: { count: Object.keys(clean).length } });
    res.json({ env: clean, needsRecreate: project.status === 'running' });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Set project published ports (validated + conflict-checked, applied on recreate)
app.put('/api/projects/:slug/ports', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    if (!Array.isArray((req.body || {}).ports)) {
      throw new HttpError(400, 'ports must be an array of integers');
    }
    const clean = validatePortSet(req.body.ports, { max: 50 });
    const result = await updateProjectPorts(req.params.slug, clean, req.user?.id);
    recordAudit('project-ports', true, req.ip);
    res.json({ ports: result.project.ports, needsRecreate: result.needsRecreate });
  } catch (err: any) {
    recordAudit('project-ports', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message, ...(err.taken ? { taken: err.taken } : {}) });
  }
});

// Set project resource limits (CPU / memory — applied on recreate).
// Partial-update contract: only keys present in the body change; `null`
// clears; omitted keys survive untouched.
app.put('/api/projects/:slug/limits', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    const raw = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const patch: Partial<ProjectLimits> = {};
    if ('cpu' in raw) patch.cpu = raw.cpu;
    if ('memory' in raw) patch.memory = raw.memory;
    const result = await updateProjectLimits(req.params.slug, patch, req.user?.id);
    recordAudit('project-limits', true, req.ip);
    res.json({ limits: result.limits, needsRecreate: result.needsRecreate });
  } catch (err: any) {
    recordAudit('project-limits', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ── Static-site serve (python3 http.server inside the container) ──────
// Persisted per-project toggle (meta.serve); runs `python3 -m http.server
// <port> -d /workspace` so static workspace files are reachable over HTTP.
// Auto re-runs after container start/recreate via ensureServeRunning.

// Read the honest serve state (config + a live probe when running).
app.get('/api/projects/:slug/serve', requireProjectAccess('viewer'), async (req, res) => {
  try {
    res.json({ serve: await serveStatus(req.params.slug) });
  } catch (err: any) {
    res.status(err.statusCode || 404).json({ error: err.message });
  }
});

// Start serving on a given (or defaulted) published port.
app.post('/api/projects/:slug/serve', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const meta = loadMeta(req.params.slug);
    if (!meta) return res.status(404).json({ error: 'Project not found' });
    const { port } = (req.body as any) || {};
    const cfg = sanitizeServeConfig({ enabled: true, port }, meta.serve, meta.ports || []);
    const serve = await startServeProcess(req.params.slug, cfg.port!, String(cfg.port), req.user?.id);
    recordAudit('serve-start', true, req.ip);
    res.json({ serve });
  } catch (err: any) {
    recordAudit('serve-start-failed', false, req.ip);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Stop serving (keeps config for UX memory, enabled=false).
app.post('/api/projects/:slug/serve/stop', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const serve = await stopServeProcess(req.params.slug, req.user?.id);
    recordAudit('serve-stop', true, req.ip);
    res.json({ serve });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// git clone into the workspace
app.post('/api/projects/:slug/clone', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const { url, fullHistory } = req.body || {};
    if (!url || !String(url).trim()) {
      return res.status(400).json({ error: 'Git repository URL is required' });
    }
    const result = await cloneIntoWorkspace(req.params.slug, url, req.user?.id, fullHistory === true);
    recordAudit('git-clone', true, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(201).json(result);
  } catch (err: any) {
    recordAudit('git-clone', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

app.get('/api/projects/:slug/git', requireProjectAccess('viewer'), async (req, res) => {
  try {
    const repositories = await listProjectGitRepositories(WORKSPACES_ROOT, req.params.slug);
    res.json({ repositories });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.get('/api/projects/:slug/git/credentials', requireProjectAccess('editor'), async (req: any, res) => {
  try {
    res.json({ credentials: await listGitCredentials(req.user?.id) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/git/credentials', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const credential = await saveGitCredential(req.user?.id, req.body?.host, req.body?.username, req.body?.password);
    recordAudit('git-credential-save', true, req.ip, req.user?.id);
    res.status(201).json({ credential });
  } catch (err: any) {
    recordAudit('git-credential-save', false, req.ip, req.user?.id);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

app.delete('/api/projects/:slug/git/credentials', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const removed = await removeGitCredential(req.user?.id, req.body?.host);
    recordAudit('git-credential-delete', true, req.ip, req.user?.id);
    res.json({ ok: true, removed });
  } catch (err: any) {
    recordAudit('git-credential-delete', false, req.ip, req.user?.id);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/git/push', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await pushProjectGit(WORKSPACES_ROOT, req.params.slug, req.body?.path ?? '', req.user?.id);
    recordAudit('git-push', true, req.ip, req.user?.id, {
      slug: req.params.slug,
      branch: result.branch,
      upstream: result.upstream,
    });
    res.json(result);
  } catch (err: any) {
    recordAudit('git-push', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

app.post('/api/projects/:slug/git/fetch', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await fetchProjectGit(WORKSPACES_ROOT, req.params.slug, req.body?.path ?? '', req.user?.id);
    recordAudit('git-fetch', true, req.ip, req.user?.id, { slug: req.params.slug, remote: result.remote });
    res.json(result);
  } catch (err: any) {
    recordAudit('git-fetch', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

app.post('/api/projects/:slug/git/stage', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await stageProjectGitFiles(WORKSPACES_ROOT, req.params.slug, req.body?.path ?? '', req.body?.paths);
    recordAudit('git-stage', true, req.ip, req.user?.id, { slug: req.params.slug, count: result.paths.length });
    res.json(result);
  } catch (err: any) {
    recordAudit('git-stage', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/git/unstage', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await unstageProjectGitFiles(WORKSPACES_ROOT, req.params.slug, req.body?.path ?? '', req.body?.paths);
    recordAudit('git-unstage', true, req.ip, req.user?.id, { slug: req.params.slug, count: result.paths.length });
    res.json(result);
  } catch (err: any) {
    recordAudit('git-unstage', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/git/commit', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await commitProjectGit(
      WORKSPACES_ROOT,
      req.params.slug,
      req.body?.path ?? '',
      req.body?.message,
      req.body?.authorName,
      req.body?.authorEmail,
    );
    recordAudit('git-commit', true, req.ip, req.user?.id, {
      slug: req.params.slug,
      branch: result.branch,
      commit: result.commit,
    });
    res.json(result);
  } catch (err: any) {
    recordAudit('git-commit', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/git/pull', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await pullProjectGit(WORKSPACES_ROOT, req.params.slug, req.body?.path ?? '', req.user?.id);
    recordAudit('git-pull', true, req.ip, req.user?.id, {
      slug: req.params.slug,
      branch: result.branch,
      upstream: result.upstream,
    });
    res.json(result);
  } catch (err: any) {
    recordAudit('git-pull', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

app.post('/api/projects/:slug/git/branch', requireProjectAccess('editor'), userWriteLimiter, async (req: any, res) => {
  try {
    const result = await checkoutProjectGitBranch(
      WORKSPACES_ROOT,
      req.params.slug,
      req.body?.path ?? '',
      req.body?.branch,
      req.body?.create === true,
      req.body?.remoteBranch,
    );
    recordAudit(req.body?.create === true ? 'git-branch-create' : 'git-branch-switch', true, req.ip, req.user?.id, {
      slug: req.params.slug,
      branch: result.branch,
    });
    res.json(result);
  } catch (err: any) {
    recordAudit(req.body?.create === true ? 'git-branch-create' : 'git-branch-switch', false, req.ip, req.user?.id, { slug: req.params.slug });
    res.status(err.statusCode || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

// Runtime stats (CPU / memory / uptime)
app.get('/api/projects/:slug/stats', requireProjectAccess('viewer'), async (req, res) => {
  try {
    res.json({ stats: await getProjectStats(req.params.slug) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// HTTP health check for each published port
app.get('/api/projects/:slug/ports/check', requireProjectAccess('viewer'), async (req, res) => {
  try {
    res.json({ checks: await checkProjectPorts(req.params.slug) });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ── Project workspace files ───────────────────────────────────
app.get('/api/projects/:slug/files', requireProjectAccess('viewer'), (req, res) => {
  try {
    const listing = listWorkspaceFiles(req.params.slug, String(req.query.path || '').trim() || undefined);
    res.json(listing);
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.get('/api/projects/:slug/file', requireProjectAccess('viewer'), (req, res) => {
  try {
    const rel = String(req.query.path || '').trim();
    if (!rel) return res.status(400).json({ error: 'Missing path query' });
    res.json(readWorkspaceFile(req.params.slug, rel));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Stream a workspace file's raw bytes (images, binaries, downloads).
app.get('/api/projects/:slug/file/raw', requireProjectAccess('viewer'), (req, res) => {
  try {
    const rel = String(req.query.path || '').trim();
    if (!rel) return res.status(400).json({ error: 'Missing path query' });
    const { stream, size, mime } = streamWorkspaceFile(req.params.slug, rel);
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(size));
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(rel))}"`);
    }
    // The stream is ALREADY OPEN — it is a link-free verified descriptor, not
    // a name waiting to be opened — so there is no 'open' event to wait for
    // (verified on Node 22 and 24: a stream created with `fd` never emits it)
    // and piping must start right now, or the response hangs forever.
    // `res.on('close')` covers a client abort mid-download: destroying the
    // stream closes the descriptor (autoClose), so no fd leaks either way.
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.delete('/api/projects/:slug/file', requireProjectAccess('editor'), (req, res) => {
  try {
    const rel = String(req.query.path || '').trim();
    if (!rel) return res.status(400).json({ error: 'Missing path query' });
    res.json(deleteWorkspacePath(req.params.slug, rel));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Create or overwrite a text file in the workspace
app.put('/api/projects/:slug/file', requireProjectAccess('editor'), (req, res) => {
  try {
    const rel = String(req.query.path || '').trim();
    if (!rel) return res.status(400).json({ error: 'Missing path query' });
    const content = (req.body || {}).content;
    res.json(writeWorkspaceFile(req.params.slug, rel, typeof content === 'string' ? content : ''));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Rename/move a file or directory within the workspace
app.post('/api/projects/:slug/file/rename', requireProjectAccess('editor'), (req, res) => {
  try {
    const from = String((req.body || {}).from || '').trim();
    const to = String((req.body || {}).to || '').trim();
    if (!from || !to) return res.status(400).json({ error: 'from and to are required' });
    res.json(renameWorkspacePath(req.params.slug, from, to));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ── npm scripts ───────────────────────────────────────────────
app.get('/api/projects/:slug/scripts', requireProjectAccess('viewer'), (req, res) => {
  try {
    // F4: this was `path.resolve(WORKSPACES_ROOT, slug)` + `existsSync` +
    // `readFileSync` with NO containment and no slug fold — a planted
    // `package.json -> /app/data/users.json` (or any host file) was served to
    // any project viewer. Route it through the link-free read primitive like
    // every other workspace read; requireProjectAccess has already folded the
    // slug, so gate and act see the same value. Missing file keeps the old
    // `{scripts:{}}` answer (team-access asserts it), a refused link/dir is an
    // honest 400 that never carries the target's bytes, and unparseable JSON
    // still reads as "no scripts".
    let pkg: any = {};
    try {
      const read = readContainedFile(WORKSPACES_ROOT, req.params.slug, 'package.json', {
        maxBytes: 4 * 1024 * 1024,
        invalidMessage: 'Invalid path',
        missingMessage: 'Path not found',
      });
      pkg = JSON.parse(read.data.toString('utf8'));
    } catch (err: any) {
      if (err instanceof HttpError) {
        if (err.statusCode === 404) return res.json({ scripts: {} });
        throw err;
      }
      /* invalid json — treat as no scripts */
    }
    res.json({ scripts: pkg?.scripts || {} });
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/projects/:slug/scripts/run', requireProjectAccess('editor'), rateLimit('strict', RATE_WINDOW, RATE_STRICT_MAX), async (req, res) => {
  try {
    const name = String((req.body || {}).script || '').trim();
    if (!/^[A-Za-z0-9:_-]{1,64}$/.test(name)) {
      return res.status(400).json({ error: 'Invalid script name' });
    }
    res.json(await runProjectScript(req.params.slug, name));
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.get('/api/projects/:slug/subdir', requireProjectAccess('viewer'), (req, res) => {
  try {
    const info = resolveProjectSubdir(req.params.slug);
    res.json(info);
  } catch (err: any) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * Parse the client-supplied `paths` field: { "<original filename>": "<folder/name>" }.
 *
 * This field was ALWAYS dead code. multer hands multipart fields over as
 * strings, so `req.body.paths` was the raw JSON text and the old
 * `req.body.paths?.[file.originalname]` indexed into a STRING (undefined for
 * any real filename) — every upload silently fell back to `file.originalname`
 * and landed in the workspace root. Uploading into a folder selected in the
 * Files tab therefore never worked, and the folder prefix the UI sends was
 * discarded without a word.
 *
 * Parsing it makes the documented feature real, which is also why the write
 * target now goes through workspace-paths-core: the subdirectory the client
 * asks for is now attacker-influenced input that reaches the filesystem.
 */
/** Workspace-relative POSIX form of an absolute path already inside `base`. */
function workspaceRelative(base: string, target: string): string {
  return path.relative(base, target).split(path.sep).join('/');
}

/**
 * Resolve a target path inside the workspace; if a file already exists there,
 * append a numeric suffix before the extension so re-uploads never overwrite.
 * The candidate is returned verbatim — the caller re-proves containment for it.
 */
function uniqueTargetPath(base: string, target: string): string {
  const ext = path.extname(target);
  const stem = path.join(path.dirname(target), path.basename(target, ext));
  for (let i = 1; i < 1000; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

// ── Serve frontend static build if present ───────────────────
const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(frontendDist)) {
  /**
   * Early Hints for the SPA shell: the built index.html names the eager
   * entry chunks, and the browser cannot know them until it has fetched and
   * PARSED the document — the classic cold-waterfall tax. Emit a Link header
   * alongside every index.html response (static mount, SPA fallback, and the
   * /103 Early Hints frame the bare-HTTP connection makes for free) so the
   * fetches for the entry + the two keep-alive tool chunks START in parallel
   * with the document download instead of after it.
   *
   * Built once at boot from dist/index.html (vite injects hashed names, so
   * the set only changes across deploys); a missing/broken manifest simply
   * emits nothing — the page loads exactly as before. Only in-dist `assets/`
   * refs are trusted (script/modulepreload/link-rel injection); an absolute
   * or oddball URL is left alone rather than probed.
   */
  /**
   * Matches ONLY relative in-dist references: `./assets/x.js` (module
   * scripts) and `/assets/x.css` (the entry stylesheet vite emits). Anchored
   * on the `assets/` segment so an oddball absolute URL (`https://…`) or a
   * different namespace can never be blindly re-served from this origin.
   */
  const EARLY_HINTS_RE = /<(?:script[^>]+src|link[^>]+rel="(?:modulepreload|stylesheet)")[^>]+href="(\.?\/assets\/[^"?]+)"/g;
  let earlyHints: string[] = [];
  try {
    const idxPath = path.join(frontendDist, 'index.html');
    const html = fs.readFileSync(idxPath, 'utf8');
    const seen = new Set<string>();
    for (const m of html.matchAll(EARLY_HINTS_RE)) {
      const url = m[1].replace(/^\.\//, '/'); // `./assets/x.js` → `/assets/x.js` for the Link header
      if (seen.has(url)) continue;
      seen.add(url);
      // url is root-relative (`/assets/x.css`) — the `<` `>` delimiters are
      // the Link-header URL framing, nothing more.
      earlyHints.push(`<${url}>; rel=preload; as=${url.endsWith('.css') ? 'style' : 'script'}`);
    }
  } catch {
    earlyHints = []; // best effort — never block the SPA over hints
  }
  if (earlyHints.length) console.log(`[Madar] Early Hints for SPA shell: ${earlyHints.length} resource(s)`);
  const sendShell = (res: any, filePath: string) => {
    if (earlyHints.length) res.setHeader('Link', earlyHints.join(', '));
    res.setHeader('Cache-Control', 'no-cache'); // the shell revalidates; /assets/* stays immutable
    res.sendFile(filePath);
  };
  app.use(express.static(frontendDist, {
    maxAge: '7d',
    immutable: true,
    setHeaders(res, filePath) {
      // index.html must always revalidate — it's the SPA entry point that
      // references hashed Vite assets under /assets/*.
      if (filePath.endsWith('index.html')) {
        if (earlyHints.length) res.setHeader('Link', earlyHints.join(', '));
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
  // SPA fallback — catch-all (Express 5 compatible). no-cache parity with
  // the static mount: sendFile's heuristic caching (max-age=0 + ETag) made a
  // deep link to /ide or /opencode serve a STALE shell for a whole browser
  // session, then point at an already-pruned dist asset.
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    sendShell(res, path.join(frontendDist, 'index.html'));
  });
  console.log(`[Madar] Serving frontend from ${frontendDist}`);
}

// ── Error handler ────────────────────────────────────────────
app.use((err: any, _req: any, res: any, next: any) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  // body-parser rejections (malformed JSON / non-object JSON payloads) are
  // client errors — surface them as 400, not 500.
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    return res.status(400).json({ error: err.type === 'entity.parse.failed' ? 'Invalid JSON body' : 'Request body too large' });
  }
  // multer oversize uploads are 413 (Payload Too Large), not generic 400s.
  // `limitBytes` is tagged by wrappers that know their cap (chat uploads), so
  // the client learns the real limit instead of a bare "File too large".
  if (err?.code === 'LIMIT_FILE_SIZE') {
    const limitBytes = Number(err?.limitBytes);
    const suffix =
      Number.isFinite(limitBytes) && limitBytes > 0
        ? ` (max ${Number.isInteger(limitBytes / (1024 * 1024)) ? limitBytes / (1024 * 1024) : (limitBytes / (1024 * 1024)).toFixed(1)} MB)`
        : '';
    return res.status(413).json({ error: `File too large${suffix}` });
  }
  // multer rejections (unexpected fields) are client errors.
  if (typeof err?.code === 'string' && err.code.startsWith('LIMIT_')) {
    return res.status(400).json({ error: 'Upload rejected' });
  }
  console.error('[Madar] Unhandled error:', err?.stack || err);
  res.status(500).json({ error: 'Internal server error' });
});

// ── Start ────────────────────────────────────────────────────
const server = http.createServer(app);
attachWebSockets(server);

// Embedded-surface proxy: the ONLY route to code-server + opencode web, both
// of which are loopback-bound inside this container. Separate listener because
// opencode hardcodes absolute asset paths and therefore has to own its own
// origin root; the dashboard's own origin is already spoken for by the SPA.
const embedProxyServer = startEmbedProxy(EMBED_PROXY_PORT);

server.listen(PORT, HOST, () => {
  boundPort = boundServerPort(server.address(), PORT);
  console.log(`[Madar] Dashboard on http://${HOST}:${boundPort}`);
  console.log(`[Madar] WebSocket hub on ws://${HOST}:${boundPort}/ws`);
  if (PORT === 0) console.log(`[Madar] TEST_API_PORT=${boundPort}`);
  console.log(`[Madar] Workspaces root: ${WORKSPACES_ROOT}`);
  console.log(`[Madar] opencode web (loopback-only) on port ${OPENCODE_INTERNAL_PORT}`);
  console.log(`[Madar] Chat model: ${getChatConfig().model}`);
  console.log(`[Madar] Docker socket: /var/run/docker.sock`);
});

function shutdown(): void {
  embedProxyServer.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// Automatic orphaned-workspace cleanup (boot + every WSD_JANITOR_INTERVAL_MS).
startJanitor();

// Flip delegations left `running` by a crashed server to failed.
reconcileRunningDelegations();

// Flip any component update left mid-flight by a crashed server to failed.
componentUpdates.reconcileStaleStates();

// Re-apply persisted 'ok' component updates that a container rebuild discarded
// (boot-time upgrade survival; fire-and-forget, never blocks boot).
startBootUpdatesReapply();

// Per-project automated snapshot captures (boot + every WSD_SNAPSHOT_SWEEP_MS).
snapAuto.startSnapshotAutomation();

// Project-intelligence digests: first flip any run orphaned by a crashed server
// (running → failed), then start the periodic sweep (boot + every
// WSD_DIGEST_SWEEP_MS, one deferred pass at boot).
digest.reconcileRunningDigests();
digest.startDigestAutomation();

// Container-crash detection (boot + every WSD_ALERT_SWEEP_MS) — WebSocket-
// independent, so crashes are caught even with zero browsers connected.
startAlertsAutomation();

// Orphaned-attachment upload cleanup (boot + every WSD_ATTACHMENT_GC_MS).
startAttachmentGcSweep();

// Workspaces bind-mount audit (boot + every WSD_MOUNT_AUDIT_MS): resolves the
// host bind source for project containers and reports a broken mount instead of
// letting every project file land in a directory nobody can see.
startWorkspaceMountAudit();
