/**
 * audit-store.ts
 * Append-only activity log (data/audit.json).
 * Records auth-sensitive events so every user can review their OWN account
 * activity (Profile → Account Activity) while the owner reviews the full
 * security log from Settings. Capped at the most recent 100 entries.
 */
import fs from 'fs';
import path from 'path';

import { withFileLock } from './write-queue';

const DATA_DIR = process.env.WSD_DATA_DIR || '/app/data';
const AUDIT_FILE = path.join(DATA_DIR, 'audit.json');
const MAX_ENTRIES = 100;

export type AuditEvent =
  | 'setup'
  | 'login'
  | 'login-failed'
  | 'logout-all'
  | 'logout-all-failed'
  | 'password-change'
  | 'password-change-failed'
  | 'providers-lock-change'
  | 'providers-lock-change-failed'
  | 'providers-unlock'
  | 'providers-unlock-failed'
  | 'providers-unlock-cooldown'
  | 'providers-relock'
  | '2fa-enabled'
  | '2fa-enabled-failed'
  | '2fa-disabled'
  | '2fa-disabled-failed'
  | 'login-2fa-failed'
  | 'backup-export'
  | 'backup-import'
  | 'snapshot-export'
  | 'snapshot-import'
  | 'project-zip'
  | 'snapshot-save'
  | 'snapshot-download'
  | 'snapshot-delete'
  | 'snapshot-restore'
  | 'snapshot-config-change'
  | 'project-tags'
  | 'canvas-save'
  | 'project-ports'
  | 'project-limits'
  | 'serve-start'
  | 'serve-start-failed'
  | 'serve-stop'
  | 'workspace-janitor'
  | 'archive-delete'
  | 'archive-empty'
  | 'archive-restore'
  | 'project-files-deleted'
  | 'opencode-open'
  | 'opencode-open-failed'
  | 'embed-session'
  | 'opencode-studio'
  | 'opencode-update'
  | 'opencode-update-failed'
  | 'opencode-update-rollback'
  | 'code-server-update'
  | 'code-server-update-failed'
  | 'code-server-update-rollback'
  | 'updates-check'
  | 'user-created'
  | 'user-role-changed'
  | 'user-role-change-failed'
  | 'user-permissions-changed'
  | 'user-permissions-change-failed'
  | 'user-password-reset'
  | 'user-password-reset-failed'
  | 'user-deleted'
  | 'member-added'
  | 'member-removed'
  | 'member-role-changed'
  | 'ownership-transferred'
  | 'ownership-transferred-failed'
  | 'profile-update'
  | 'avatar-upload'
  | 'avatar-remove'
  | 'container-crash'
  | 'webhook-send'
  | 'webhook-send-failed'
  | 'webhook-config-change'
  | 'webhook-config-change-failed'
  | 'chat-channel-settings'
  | 'chat-channel-settings-failed'
  | 'agent-run'
  | 'agent-run-failed'
  | 'digest-config-change'
  | 'digest-generate'
  | 'digest-delete'
  | 'suggestion-dismiss'
  | 'suggestion-accept'
  | 'git-clone'
  | 'git-stage'
  | 'git-unstage'
  | 'git-commit'
  | 'git-pull'
  | 'git-push'
  | 'git-fetch'
  | 'git-credential-save'
  | 'git-credential-delete'
  | 'git-branch-create'
  | 'git-branch-switch'
  | 'mount-audit'
  | 'workspace-image-refresh'
  | 'workspace-image-refresh-failed';

export interface AuditEntry {
  ts: string;
  event: AuditEvent;
  ok: boolean;
  ip?: string;
  /** The user whose ACCOUNT this event concerns (used for Account Activity). */
  userId?: string;
  /**
   * Optional event-scoped context (e.g. `{slug}` for a project-scoped action).
   * The log is a flat, untyped record by design: every renderer reads the keys
   * it knows, so an unknown bag is inert rather than breaking.
   */
  details?: Record<string, string | number | boolean | null>;
}

function loadEntries(): AuditEntry[] {
  try {
    if (!fs.existsSync(AUDIT_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Record an event; failures to persist are non-fatal by design.
 * Pass userId for account-scoped events (logins, security changes, profile
 * edits) so Profile → Account Activity can filter to a single user while the
 * admin's global Security Activity log keeps everything.
 * Pass details for project-scoped events that must be traceable to a project
 * (opencode-open, …) — the flat log has no other place to record which one.
 */
export function recordAudit(
  event: AuditEvent,
  ok: boolean,
  ip?: string,
  userId?: string,
  details?: Record<string, string | number | boolean | null>
): void {
  withFileLock('audit', () => {
    try {
      const entries = loadEntries();
      entries.push({
        ts: new Date().toISOString(),
        event,
        ok,
        ...(ip ? { ip } : {}),
        ...(userId ? { userId } : {}),
        ...(details && Object.keys(details).length ? { details } : {}),
      });
      const trimmed = entries.slice(-MAX_ENTRIES);
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(AUDIT_FILE, JSON.stringify(trimmed, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      /* auditing must never break the request flow */
    }
  });
}

/** Most recent entries first. */
export function listAudit(limit = 50, offset = 0): { entries: AuditEntry[]; total: number } {
  const all = loadEntries().reverse();
  const total = all.length;
  return { entries: all.slice(offset, offset + Math.min(Math.max(limit, 1), MAX_ENTRIES)), total };
}

/** Account-scoped activity: most recent first, filtered to one user. */
export function listUserActivity(userId: string, limit = 50, offset = 0): { entries: AuditEntry[]; total: number } {
  const all = loadEntries().filter((e) => e.userId === userId).reverse();
  const total = all.length;
  return { entries: all.slice(offset, offset + Math.min(Math.max(limit, 1), MAX_ENTRIES)), total };
}
