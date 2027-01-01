import { useState, useEffect, useRef } from 'preact/hooks';
import { Download, TriangleAlert, Globe, Copy, Loader2, Check, X, Pencil, FileArchive, Folder, FileText, FileCode, FileJson, FileImage, Home, Bot, FolderOpen, ScrollText, SquareTerminal, StickyNote, Wrench, Users, Camera, PenTool, History, MessageSquare, BrainCircuit, Link2, Sparkles, Lightbulb, GitBranch, RefreshCw, Upload, KeyRound, Trash2 } from 'lucide-preact';
import { useHashLocation } from 'wouter/use-hash-location';
import {
  getProject,
  getProjectEnv,
  startProject,
  stopProject,
  deleteProject,
  updateProject,
  recreateProject,
  setProjectEnv,
  setProjectPorts,
  setProjectLimits,
  cloneProject,
  getProjectGit,
  pushProjectGit,
  fetchProjectGit,
  getGitCredentials,
  saveGitCredential,
  deleteGitCredential,
  stageProjectGit,
  unstageProjectGit,
  commitProjectGit,
  pullProjectGit,
  checkoutProjectGitBranch,
  updateProjectTags,
  getProjectStats,
  checkProjectPorts,
  getChatContext,
  getIdeStatus,
  listProjectFiles,
  getProjectFile,
  fetchProjectFileRaw,
  saveProjectFile,
  renameProjectPath,
  deleteProjectFile,
  uploadFiles,
  getProjectScripts,
  runProjectScript,
  getProjectSubdir,
  getLogs,
  wsUrl,
  exportProjectSnapshot,
  exportProjectZip,
  crashSummary,
  startServe,
  stopServe,
  clearProjectCrash,
  canOpenProjectWorkspace,
  assertNeverFileEntry,
} from '../api';
import type {
  Project,
  ProjectStats,
  PortHealth,
  SubdirInfo,
  FileEntry,
  FilePreview,
  ChatContext,
  ProjectGitRepository,
  ProjectGitChange,
  GitCredentialMeta,
} from '../api';
import { NotesPanel } from '../components/NotesPanel';
import { ReviewsPanel } from '../components/ReviewsPanel';
import { AgentRunPanel } from '../components/AgentRunPanel';
import { fmtCpu, fmtMem, limitsPending } from '../lib/limits';
import { fmtAction } from '../lib/activity-meta';
import { ProjectChat } from '../components/ProjectChat';
import { ProjectTerminal } from '../components/ProjectTerminal';
import { ConfirmModal } from '../components/ConfirmModal';
import { TeamPanel } from '../components/TeamPanel';
import { SnapshotsPanel } from '../components/SnapshotsPanel';
import { DigestPanel } from '../components/DigestPanel';
import { SuggestionsPanel } from '../components/SuggestionsPanel';
import { ActivityPanel } from '../components/ActivityPanel';
import { ProjectCanvas } from '../components/ProjectCanvas';
import { CrashBadge } from '../components/CrashBadge';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import { usePresence } from '../usePresence';
import { useDocumentVisible } from '../lib/visibility';
import { VSCodeIcon, OpencodeIcon } from '../components/brand-icons';

type Tab = 'overview' | 'chat' | 'files' | 'reviews' | 'logs' | 'terminal' | 'notes' | 'scripts' | 'team' | 'activity' | 'snapshots' | 'canvas' | 'agents' | 'digests' | 'suggestions';

const VALID_TABS: readonly Tab[] = ['overview', 'chat', 'files', 'reviews', 'logs', 'terminal', 'notes', 'scripts', 'team', 'activity', 'snapshots', 'canvas', 'agents', 'digests', 'suggestions'];

/** i18n keys per tab — labels resolve through useI18n at render time. */
const TAB_KEYS: Record<Tab, string> = {
  overview: 'project.overview',
  chat: 'project.chat',
  files: 'project.files',
  reviews: 'project.reviews',
  logs: 'project.logs',
  terminal: 'project.terminal',
  notes: 'project.notes',
  scripts: 'project.scripts',
  team: 'project.team',
  activity: 'project.activity',
  snapshots: 'project.snapshots',
  canvas: 'project.canvas',
  agents: 'project.agents',
  digests: 'digest.tab',
  suggestions: 'suggestions.tab',
};

const TAB_ICON: Record<Tab, any> = {
  overview: Home,
  chat: Bot,
  files: FolderOpen,
  reviews: MessageSquare,
  logs: ScrollText,
  terminal: SquareTerminal,
  notes: StickyNote,
  scripts: Wrench,
  team: Users,
  activity: History,
  snapshots: Camera,
  canvas: PenTool,
  agents: BrainCircuit,
  digests: Sparkles,
  suggestions: Lightbulb,
};

function fmtBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

function fmtUptime(startedAt: string | null): string {
  if (!startedAt) return '—';
  const s = Math.round((Date.now() - new Date(startedAt).getTime()) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

function relTime(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Localized failure copy starts with the fail/error prefix in both languages
// (فشل/خطأ/منافذ غير صالحة/لا توجد/تعذّر) — match either language.
function msgRole(m: string | null): 'alert' | 'status' | undefined {
  return m && /^(Failed|No valid|Invalid|Save failed|Clone failed|Error|In use|Ports already|فشل|خطأ|تعذّر|منافذ غير صالحة|لا توجد)/i.test(m) ? 'alert' : m ? 'status' : undefined;
}

export function Project({ params }: { params: { slug: string } }) {
  // wouter's :slug captures query strings too (hash routing), so strip `?tab=…`.
  const slug = (params.slug || '').split('?')[0];
  const [location, setLocation] = useHashLocation();
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const [project, setProject] = useState<Project | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState<string | null>(null);
  const [ideRunning, setIdeRunning] = useState<boolean | null>(null);
  const [subdirInfo, setSubdirInfo] = useState<SubdirInfo | null>(null);
  const [liveStats, setLiveStats] = useState<ProjectStats | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [lifeBusy, setLifeBusy] = useState(false);
  const [ideNotice, setIdeNotice] = useState<string | null>(null);
  const onlineUsers = usePresence(slug);

  const visible = useDocumentVisible();
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Deep-linkable tabs via `?tab=<name>`. wouter's hash router relocates the
  // query into the real window.location.search, so match that first. A `path=`
  // query pre-fills the Reviews composer (from the Files tab "Review" button).
  const [reviewInitialPath, setReviewInitialPath] = useState('');
  useEffect(() => {
    const src = window.location.search || location || '';
    const m = src.match(/[?&]tab=([a-z]+)/);
    if (m && (VALID_TABS as readonly string[]).includes(m[1])) setTab(m[1] as Tab);
    const pm = src.match(/[?&]path=([^&]*)/);
    if (pm) {
      try {
        setReviewInitialPath(decodeURIComponent(pm[1]));
      } catch {
        setReviewInitialPath(pm[1]);
      }
    } else {
      setReviewInitialPath('');
    }
  }, [location]);

  // After a deep-link from the file preview ("Review" button), the popup closes
  // and focus would land on <body> — move it to the composer's file-path field
  // (or the tabpanel for viewers, who have no composer) once the tab mounts.
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (tab !== 'reviews' || !reviewInitialPath) return;
    if (pathInputRef.current) pathInputRef.current.focus();
    else paneRef.current?.focus();
  }, [tab]);

  // Viewer members (and non-members) get a read-only board; owners/admins edit.
  // System editors are global writers — they pass even without membership.
  const projectMember = project?.members?.find((m) => m.userId === user?.id);
  const legacyProject = !!project && !project.ownerId && !(project.members?.length);
  const readOnly = !!project && !!user &&
    user.role !== 'admin' && user.role !== 'editor' &&
    project.ownerId !== user.id &&
    !legacyProject &&
    projectMember?.role !== 'admin' &&
    projectMember?.role !== 'editor' &&
    !(projectMember && user.permissions?.projectWrite);

  // Opening a workspace calls the editor-gated POST /api/opencode/open, so a
  // viewer gets a disabled button instead of a button that can only 403. The
  // IDE button is deliberately NOT gated: code-server is a single shared
  // service rooted at /workspaces and the /ide route has no per-project gate.
  const canOpenOpencode = !!project && canOpenProjectWorkspace(user, project);

  // This notice reports a FAILURE ("VS Code is not running yet"), so it is not
  // auto-dismissed: it is a persistent live region that clears only once the
  // condition it reports is actually gone, letting a screen reader announce it
  // once and leaving it readable afterwards. A 4s timeout removed the text from
  // the tree before assistive tech could announce it.
  useEffect(() => {
    if (ideRunning) setIdeNotice(null);
  }, [ideRunning]);

  /** Localized copy for the WS 'missing' status (outside JSX scope). */
  const t2ProjectDeleted = (): string =>
    lang === 'ar' ? 'تم حذف هذا المشروع.' : 'Project was deleted.';

  const load = async () => {
    try {
      const { project } = await getProject(slug);
      setProject(project);
      setError(null);
    } catch (err: any) {
      // A 404 means the project is gone (deleted elsewhere) — leave instead
      // of parking the user on a dead error banner. Transient network errors
      // (no status) keep the current banner behavior.
      if (err?.status === 404) {
        setLocation('/projects');
        return;
      }
      setError(err.message);
    }
  };

  // WebSocket for live status + stats updates
  useEffect(() => {
    let closed = false;
    let timer: number | null = null;
    let socket: WebSocket | null = null;

    // Always fetch full project data on mount
    load();

    const connectWs = () => {
      if (closed) return;
      try {
        socket = new WebSocket(wsUrl(`/ws/projects/${slug}/status`));
      } catch {
        socket = null;
      }
      if (!socket) { startPolling(); return; }

      socket.onmessage = (ev) => {
        if (closed) return;
        let msg: any;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'error') { socket?.close(); setWsConnected(false); if (!closed) startPolling(); return; }
        if (msg.type === 'ready' || msg.type === 'update') {
          setWsConnected(true);
          if (msg.status === 'missing') {
            setError(t2ProjectDeleted());
            setLiveStats(null);
            setLocation('/projects');
            return;
          }
          setProject((prev) => {
            if (!prev) return prev;
            return { ...prev, status: msg.status };
          });
          if (msg.stats !== undefined) setLiveStats(msg.stats);
        }
      };

      const fail = () => { socket?.close(); setWsConnected(false); if (!closed) startPolling(); };
      socket.onerror = fail;
      socket.onclose = () => { setWsConnected(false); if (!closed) startPolling(); };
    };

    const startPolling = () => {
      if (timer) return;
      const tick = async () => {
        if (!visibleRef.current) return; // skip when hidden
        try {
          const { project } = await getProject(slug);
          if (!closed) { setProject(project); setError(null); }
        } catch { /* ignore */ }
      };
      tick();
      timer = window.setInterval(tick, 5000);
    };

    connectWs();

    return () => {
      closed = true;
      if (timer) clearInterval(timer);
      try { socket?.close(); } catch { /* ignore */ }
    };
  }, [slug]);

  // When the tab becomes visible again, tick once immediately to catch up
  // on any state changes that happened while hidden.
  const prevVisible = useRef(visible);
  useEffect(() => {
    if (visible && !prevVisible.current) {
      load();
    }
    prevVisible.current = visible;
  }, [visible]);

  useEffect(() => {
    getProjectSubdir(slug)
      .then(setSubdirInfo)
      .catch(() => {});
  }, [slug]);

  const tabsRef = useRef<HTMLDivElement | null>(null);
  const pendingTabFocus = useRef<Tab | null>(null);
  useEffect(() => {
    const bar = tabsRef.current;
    if (!bar) return;
    if (pendingTabFocus.current === tab) {
      pendingTabFocus.current = null;
      bar.querySelector<HTMLElement>(`.tab-btn[data-tab="${tab}"]`)?.focus();
    }
    const active = bar.querySelector<HTMLElement>('.tab-btn.active');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab]);

  // Tab changes go into the URL so refresh/share keep the active tab. wouter's
  // navigate() would move the query OUT of the hash (see openIde), and a stale
  // ?tab= left in location.search would outrank the hash in the deep-link
  // effect above — so the query is written into the hash directly and any
  // stale search is cleared afterwards (other params are preserved raw).
  const selectTab = (tb: Tab) => {
    if (tb === tab) return;
    setTab(tb);
    const qIdx = location.indexOf('?');
    const parts: string[] = [];
    if (qIdx >= 0) parts.push(location.slice(qIdx + 1).split('&').filter((p) => !/^tab=/.test(p)).join('&'));
    if (window.location.search) parts.push(window.location.search.slice(1).split('&').filter((p) => !/^tab=/.test(p)).join('&'));
    parts.push(`tab=${tb}`);
    window.location.hash = `/project/${slug}?${parts.filter(Boolean).join('&')}`;
    if (window.location.search) history.replaceState(null, '', window.location.pathname + window.location.hash);
  };

  const onTabListKeyDown = (e: any) => {
    const idx = VALID_TABS.indexOf(tab);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (idx + 1) % VALID_TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + VALID_TABS.length) % VALID_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = VALID_TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    const t = VALID_TABS[next];
    pendingTabFocus.current = t;
    selectTab(t);
  };

  useEffect(() => {
    getIdeStatus()
      .then(({ ide }) => setIdeRunning(ide.running))
      .catch(() => setIdeRunning(false));
  }, []);

  const handleStart = async () => {
    if (lifeBusy) return;
    setLifeBusy(true);
    try {
      await startProject(slug);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLifeBusy(false);
    }
  };

  const handleStop = async () => {
    if (lifeBusy) return;
    setLifeBusy(true);
    try {
      await stopProject(slug);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLifeBusy(false);
    }
  };

  const handleDismissCrash = async () => {
    try {
      await clearProjectCrash(slug);
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleRestart = async () => {
    setConfirmRestart(true);
  };

  const [exporting, setExporting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const renameSaveRef = useRef<HTMLButtonElement | null>(null);
  const renameTriggerRef = useRef<HTMLButtonElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameReturnArmed = useRef(false);
  const [copied, setCopied] = useState(false);
  const [zipping, setZipping] = useState(false);

  const [exportOpen, setExportOpen] = useState(false);
  const exportWrap = useRef<HTMLDivElement>(null);
  const exportBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!exportOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (exportWrap.current && !exportWrap.current.contains(e.target as Node)) setExportOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExportOpen(false);
        exportBtnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, filename } = await exportProjectSnapshot(slug);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  };

  const runRestart = async () => {
    if (lifeBusy) return;
    setLifeBusy(true);
    try {
      await stopProject(slug);
      await startProject(slug);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLifeBusy(false);
      setConfirmRestart(false);
    }
  };

  const openIde = () => {
    if (!ideRunning) {
      setIdeNotice('VS Code is not running yet.');
      return;
    }
    const folder = subdirInfo?.hostPath || `/workspaces/${slug}`;
    // Set the hash directly (instead of setLocation('/ide?folder=…')): wouter's
    // navigate() pushes a query into location.search — OUTSIDE the hash — so the
    // IDE keep-alive layer (which watches hashchange) would never see the folder.
    // "#/ide?folder=/workspaces/<slug>" keeps the query inside the hash where
    // EmbeddedIDE's handler parses it.
    window.location.hash = `/ide?folder=${encodeURIComponent(folder)}`;
  };

  const openOpencode = () => {
    // Same reason as openIde: set the hash directly so the query stays INSIDE
    // the hash — wouter's navigate() would push it into location.search and the
    // opencode keep-alive layer (which watches hashchange) would never see it.
    // Opencode's handler looks up ?project=<slug> against the project list, so
    // it needs the slug — a host path would silently fall back to its home.
    window.location.hash = `/opencode?project=${encodeURIComponent(slug)}`;
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      return;
    } catch {
      // Fallback: legacy execCommand for insecure contexts / older browsers.
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch { /* clipboard unavailable */ }
    }
  };

  const handleZip = async () => {
    if (zipping) return;
    setZipping(true);
    try {
      const { blob, filename } = await exportProjectZip(slug);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setZipping(false);
    }
  };

  // Escape always cancels; blur cancels only an unchanged/empty draft, so a
  // modified draft stays open for Save or Escape. Restoring focus to the
  // rename trigger happens post-commit rather than inline: the input unmount
  // right after Escape fires onBlur, and cancelRename/handleSaveName run
  // before the re-render actually swaps the pencil button back in. The
  // handoff is ARMED by the trigger's own click, so the mount pass never fires
  // it — that steal dumped a restored-login user on this icon button instead of
  // the heading useRouteFocusReturn had just handed them.
  useEffect(() => {
    if (renaming || !renameReturnArmed.current) return;
    renameReturnArmed.current = false;
    if (renameTriggerRef.current?.isConnected) {
      try { renameTriggerRef.current.focus(); } catch { /* noop */ }
    }
  }, [renaming]);

  // Opening the editor moves the caret into the new input, for BOTH activation
  // modes. autoFocus alone is not enough: the trigger is unmounted by the very
  // activation that mounts the input, and Chromium's post-click focus fixup then
  // resets the caret to <body> — the attribute's focusing steps had already run,
  // so Space (whose click fires on keyup) and Enter alike left focus on <body>
  // and the keyboard user had to hunt for their own text field.
  useEffect(() => {
    if (!renaming) return;
    try { renameInputRef.current?.focus(); } catch { /* noop */ }
  }, [renaming]);

  const cancelRename = () => {
    setNameDraft(project?.name || '');
    setRenaming(false);
  };

  const handleSaveName = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === (project?.name || '')) {
      cancelRename();
      return;
    }
    try {
      await updateProject(slug, { name: trimmed });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setRenaming(false);
    }
  };

  return (
    <div class="view">
      {error && (
        <div class="login-error" style="margin-bottom: 12px; display:flex; align-items:center; gap:8px" role={msgRole(error)}>
          <span style="flex:1; min-width:0">{error}</span>
          <button class="btn-ghost sm icon-only" style="flex:none" aria-label={t('common.close')} onClick={() => setError(null)}>
            <X width={13} height={13} class="icon" />
          </button>
        </div>
      )}
      {ideNotice && (
        <div
          class="chat-save-msg unlock-info-note"
          style="margin-bottom: 12px"
          role="status"
          aria-live="polite"
        >
          {ideNotice}
        </div>
      )}

      <div class="detail-topbar">
        <button class="btn-ghost sm" onClick={() => setLocation('/projects')}>{t('project.backToProjects')}</button>
        <div class="detail-title-wrap">
          <div>
            {renaming ? (
              <span style="display:inline-flex; align-items:center; gap:6px; margin-bottom:10px;">
                <input
                  ref={renameInputRef}
                  type="text"
                  class="detail-title"
                  value={nameDraft}
                  onInput={(e: any) => setNameDraft((e.target as HTMLInputElement).value)}
                  onBlur={(e: FocusEvent) => {
                    const next = e.relatedTarget as HTMLElement | null;
                    if (next && renameSaveRef.current && (next === renameSaveRef.current || renameSaveRef.current.contains(next))) return;
                    const trimmed = nameDraft.trim();
                    if (!trimmed || trimmed === (project?.name || '')) cancelRename();
                  }}
                  onKeyDown={(e: KeyboardEvent) => {
                    if (e.key === 'Enter') { e.preventDefault(); handleSaveName(); }
                    if (e.key === 'Escape') { e.preventDefault(); cancelRename(); }
                  }}
                  autoFocus
                  aria-label={t('misc.projectNameAria')}
                />
                <button class="btn-primary sm" ref={renameSaveRef} onClick={handleSaveName}>{t('common.save')}</button>
              </span>
            ) : (
              <h1 class="detail-title" style="display:inline-flex;align-items:center;gap:6px; margin-bottom:10px;">
                {project?.name || t('common.loading')}
                {!readOnly && (
                  <button
                    class="btn-ghost sm icon-only"
                    style="padding:8px; margin-left:6px"
                    title={t('misc.renameProject')}
                    aria-label={t('misc.renameProject')}
                    ref={renameTriggerRef}
                    onClick={() => { renameReturnArmed.current = true; setNameDraft(project?.name || ''); setRenaming(true); }}
                  >
                    <Pencil width={13} height={13} class="icon" />
                  </button>
                )}
              </h1>
            )}
            <div class="detail-meta-line">
              <span class="detail-slug">{slug}</span>
              <button
                class={`btn-ghost sm${copied ? ' copied-flash' : ''}`}
                style="padding: 4px 8px"
                onClick={() => copy(slug)}
                aria-label={copied ? t('misc.slugCopied') : t('misc.copySlug')}
              >
                {copied ? <><Check width={13} height={13} class="icon" /> {t('project.copied')}</> : t('project.copy')}
              </button>
              <span aria-live="polite" style="display:inline-flex; align-items:center; gap:8px">
                <span class={`status-badge ${project?.status || 'missing'}`}>{project ? t(`status.${project.status}`) : '…'}</span>
                {project?.crash && <span aria-hidden="true"><CrashBadge crash={project.crash} /></span>}
              </span>
              {wsConnected && <span class="ws-live-dot" role="status" title={t('misc.liveUpdates')} aria-label={t('misc.liveUpdates')} />}
               {onlineUsers.length > 0 && (
                 <div class="presence-indicator" role="status">
                   <div class="presence-avatar-stack">
                     {onlineUsers.slice(0, 5).map(u => (
                       <span class="presence-avatar-wrap" key={u.id} title={u.username}>
                         <span class="presence-avatar">{u.username.charAt(0).toUpperCase()}</span>
                         <span class="presence-online-dot" />
                       </span>
                     ))}
                     {onlineUsers.length > 5 && (
                       <span class="presence-avatar-wrap presence-avatar-more" title={t('misc.moreOnline', { n: onlineUsers.length - 5 })}>
                         <span class="presence-avatar">+{onlineUsers.length - 5}</span>
                       </span>
                     )}
                   </div>
                   <span class="presence-count">{t('misc.online', { n: onlineUsers.length })}</span>
                 </div>
               )}
            </div>
          </div>
        </div>
        <div class="detail-actions">
           <div class="header-overflow">
             <button class="btn-ghost sm" onClick={openIde} aria-label={`${t('project.openWith')} — VS Code`}>
               <VSCodeIcon width={13} height={13} class="icon" /> {t('project.openWith')}
             </button>
             <button
               class="btn-ghost sm"
               onClick={openOpencode}
               disabled={!canOpenOpencode}
               title={canOpenOpencode ? undefined : 'Opening a project workspace needs editor access'}
             >
               <OpencodeIcon width={13} height={13} class="icon" /> Opencode
             </button>
             <span class="detail-action-sep" aria-hidden="true" />
             <span style={{ position: 'relative', display: 'inline-block' }} ref={exportWrap}>
               <button 
                 class="btn-ghost sm" 
                 onClick={() => setExportOpen(!exportOpen)}
                 ref={exportBtnRef}
                 disabled={readOnly || exporting || zipping}
                 title={readOnly ? t('misc.exportViewer') : t('misc.exportTitle')}
                 aria-haspopup="menu"
                 aria-expanded={exportOpen}
               >
                 {exporting || zipping ? <Loader2 width={13} height={13} class="icon spin" /> : <Download width={13} height={13} class="icon" />} {exporting ? t('project.backingUp') : zipping ? t('project.zipping') : t('misc.exportBtn')}
               </button>
               {exportOpen && (
                 <div class="header-menu" role="menu" style={{ right: 'auto', left: 0 }}>
                   <button role="menuitem" onClick={() => { setExportOpen(false); handleExport(); exportBtnRef.current?.focus(); }} disabled={exporting}>
                     <Download width={13} height={13} class="icon" /> {exporting ? t('project.backingUp') : t('project.backup')}
                   </button>
                   <button role="menuitem" onClick={() => { setExportOpen(false); handleZip(); exportBtnRef.current?.focus(); }} disabled={zipping}>
                     <FileArchive width={13} height={13} class="icon" /> {zipping ? t('project.zipping') : t('project.filesZip')}
                   </button>
                 </div>
               )}
             </span>
           </div>
          <button
            class={project?.status === 'running' ? 'btn-danger sm' : 'btn-primary sm'}
            onClick={() => (project?.status === 'running' ? handleStop() : handleStart())}
            disabled={readOnly || !project || lifeBusy}
            title={readOnly ? t('project.viewerNoStart') : undefined}
          >
            {lifeBusy && <Loader2 width={13} height={13} class="icon spin" />}{project?.status === 'running' ? t('common.stop') : t('common.start')}
          </button>
          <button class="btn-ghost sm restart-btn" onClick={handleRestart} disabled={readOnly || lifeBusy || project?.status !== 'running'} title={readOnly ? t('project.viewerNoRestart') : undefined}>
            {t('common.restart')}
          </button>
        </div>
      </div>

      {project?.crash && (
        <div class="panel" role="alert" style="margin-bottom: 16px; border-left: 3px solid var(--red); background: rgba(248,81,73,0.06);">
          <div style="display:flex; align-items:center; gap:8px; color: var(--red); font-weight: 600;">
            <span style="display:flex; align-items:center; gap:8px; flex:1">
              <TriangleAlert width={15} height={15} class="icon" />
              <span>{t('project.crashBanner')}</span>
              <span class="dim" style="color:var(--text-2); font-weight:400">{crashSummary(project.crash, t)}</span>
            </span>
            {!readOnly && (
              <button class="btn-ghost sm" style="white-space:nowrap" onClick={handleDismissCrash}>
                <Check width={13} height={13} class="icon" /> {t('project.dismiss')}
              </button>
            )}
          </div>
          <p class="settings-hint" style="margin: 6px 0 0">
            {project.crash.reason === 'oom'
              ? t('project.crashOom')
              : project.crash.reason === 'restart'
                ? t('project.crashRestart')
                : t('project.crashExited')}
          </p>
        </div>
      )}

      <nav class="detail-tabs" ref={tabsRef} role="tablist" aria-label={t('misc.a11yTablist')} onKeyDown={onTabListKeyDown}>
        {VALID_TABS.map((tb) => {
          const Ic = TAB_ICON[tb];
          return (
            <button
              class={`tab-btn ${tab === tb ? 'active' : ''}`}
              type="button"
              key={tb}
              role="tab"
              id={`ptab-${tb}`}
              aria-selected={tab === tb}
              tabIndex={tab === tb ? 0 : -1}
              aria-controls={`pane-${tb}`}
              data-tab={tb}
              onClick={() => selectTab(tb)}
            >
              <span class="tab-icon" aria-hidden="true"><Ic width={13} height={13} class="icon" /></span>
              {t(TAB_KEYS[tb])}
            </button>
          );
        })}
      </nav>

      <div id={`pane-${tab}`} role="tabpanel" aria-labelledby={`ptab-${tab}`} tabIndex={0} ref={paneRef}>
        {tab === 'overview' && (
          <OverviewPanel
            slug={slug}
            project={project}
            liveStats={liveStats}
            readOnly={readOnly}
            gitAuthorName={user?.profile?.displayName || user?.username || ''}
            gitAuthorEmail={user?.profile?.email || ''}
            onChanged={load}
            onError={setError}
          />
        )}
        {tab === 'chat' && <ProjectChat slug={slug} readOnly={readOnly}  />}
        {tab === 'files' && <FilesPanel slug={slug} readOnly={readOnly} />}
        {tab === 'reviews' && (
          <ReviewsPanel
            key={`${slug}:${reviewInitialPath}`}
            slug={slug}
            readOnly={readOnly}
            initialPath={reviewInitialPath}
            project={project}
            pathInputRef={pathInputRef}
          />
        )}
        {tab === 'logs' && <LogsPanel slug={slug} running={project?.status === 'running'} />}
        {tab === 'terminal' && <ProjectTerminal slug={slug} project={project} />}
        {tab === 'notes' && <NotesPanel slug={slug} readOnly={readOnly} />}
        {tab === 'scripts' && <ScriptsPanel slug={slug} readOnly={readOnly} />}
        {tab === 'team' && <TeamPanel slug={slug} project={project} onlineUsers={onlineUsers} />}
        {tab === 'activity' && <ActivityPanel slug={slug} readOnly={readOnly} />}
        {tab === 'snapshots' && <SnapshotsPanel slug={slug} readOnly={readOnly} />}
        {tab === 'canvas' && <ProjectCanvas key={slug} slug={slug} readOnly={readOnly} />}
        {tab === 'agents' && <AgentRunPanel slug={slug} readOnly={readOnly} />}
        {tab === 'digests' && <DigestPanel slug={slug} readOnly={readOnly} />}
        {tab === 'suggestions' && <SuggestionsPanel slug={slug} canEdit={!readOnly} />}
      </div>

      <ConfirmModal
        open={confirmRestart}
        danger={false}
        title={t('project.restartTitle', { slug })}
        message={t('project.restartMessage')}
        confirmLabel={t('common.restart')}
        loading={lifeBusy}
        onConfirm={runRestart}
        onCancel={() => { if (!lifeBusy) setConfirmRestart(false); }}
      />
    </div>
  );
}

// ── Overview ──────────────────────────────────────────────────
function OverviewPanel({
  slug,
  project,
  liveStats,
  readOnly,
  gitAuthorName,
  gitAuthorEmail,
  onChanged,
  onError,
}: {
  slug: string;
  project: Project | null;
  liveStats: ProjectStats | null;
  readOnly: boolean;
  gitAuthorName: string;
  gitAuthorEmail: string;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const [, setLocation] = useHashLocation();
  const { t } = useI18n();
  const [stats, setStats] = useState<ProjectStats | null>(null);
  const [checks, setChecks] = useState<PortHealth[] | null>(null);
  const [ctx, setCtx] = useState<ChatContext | null>(null);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [copiedPort, setCopiedPort] = useState<string | null>(null);

  const [editDesc, setEditDesc] = useState(false);
  const [descText, setDescText] = useState('');

  const [cloneUrl, setCloneUrl] = useState('');
  const [cloning, setCloning] = useState(false);
  const [cloneMsg, setCloneMsg] = useState<string | null>(null);
  const [cloneFullHistory, setCloneFullHistory] = useState(false);
  const [gitRepositories, setGitRepositories] = useState<ProjectGitRepository[]>([]);
  const [gitRepoPath, setGitRepoPath] = useState('');
  const [gitLoading, setGitLoading] = useState(false);
  const [gitFetching, setGitFetching] = useState(false);
  const [gitPushing, setGitPushing] = useState(false);
  const [gitWorking, setGitWorking] = useState(false);
  const [gitOperation, setGitOperation] = useState<'stage' | 'unstage' | 'commit' | 'pull' | 'branch-create' | 'branch-switch' | null>(null);
  const [gitMsg, setGitMsg] = useState<string | null>(null);
  const [gitMsgTone, setGitMsgTone] = useState<'ok' | 'err' | null>(null);
  const setGitMessage = (text: string | null, tone: 'ok' | 'err' | null = null) => {
    setGitMsg(text);
    setGitMsgTone(tone);
  };
  const [confirmGitPush, setConfirmGitPush] = useState(false);
  const [confirmGitPull, setConfirmGitPull] = useState(false);
  const [selectedGitFiles, setSelectedGitFiles] = useState<string[]>([]);
  const [gitCommitText, setGitCommitText] = useState('');
  const [gitAuthor, setGitAuthor] = useState(gitAuthorName);
  const [gitEmail, setGitEmail] = useState(gitAuthorEmail);
  const [gitUseRepositoryIdentity, setGitUseRepositoryIdentity] = useState(true);
  const [gitNewBranch, setGitNewBranch] = useState('');
  const [gitRemoteBranch, setGitRemoteBranch] = useState('');
  const [gitCredentials, setGitCredentials] = useState<GitCredentialMeta[]>([]);
  const [gitCredentialHost, setGitCredentialHost] = useState('');
  const [gitCredentialUsername, setGitCredentialUsername] = useState('');
  const [gitCredentialPassword, setGitCredentialPassword] = useState('');
  const [gitCredentialSaving, setGitCredentialSaving] = useState(false);
  const [gitCredentialMessage, setGitCredentialMessage] = useState<string | null>(null);
  const [gitCredentialError, setGitCredentialError] = useState(false);
  const gitRequestRef = useRef(0);
  const cloneUrlRef = useRef<HTMLInputElement | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const [envText, setEnvText] = useState('');
  // Project payloads no longer carry env (secrets). Editors fetch the real
  // values from the dedicated env endpoint; viewers keep the count only.
  const [envVars, setEnvVars] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (readOnly) {
      setEnvVars({});
      return;
    }
    getProjectEnv(slug)
      .then((d) => { if (!cancelled) setEnvVars(d.env || {}); })
      .catch(() => { if (!cancelled) setEnvVars({}); });
    return () => { cancelled = true; };
  }, [slug, readOnly]);
  const [envMsg, setEnvMsg] = useState<string | null>(null);

  const [portsText, setPortsText] = useState('');
  const [portsMsg, setPortsMsg] = useState<string | null>(null);
  const [savingPorts, setSavingPorts] = useState(false);
  const [editPortsOpen, setEditPortsOpen] = useState(false);
  const portsInputRef = useRef<HTMLInputElement | null>(null);

  const [servePort, setServePort] = useState<number | undefined>();
  const [serving, setServing] = useState(false);
  const [serveCopied, setServeCopied] = useState(false);

  const [cpuText, setCpuText] = useState('');
  const [memText, setMemText] = useState('');
  const [limitsMsg, setLimitsMsg] = useState<string | null>(null);
  const [savingLimits, setSavingLimits] = useState(false);
  const cpuInputRef = useRef<HTMLInputElement | null>(null);
  const memInputRef = useRef<HTMLInputElement | null>(null);
  const envInputRef = useRef<HTMLTextAreaElement | null>(null);
  const envDirtyRef = useRef(false);
  const tagsDirtyRef = useRef(false);

  const [tagInput, setTagInput] = useState('');
  const [currentTags, setCurrentTags] = useState<string[]>([]);
  const [tagsMsg, setTagsMsg] = useState<string | null>(null);
  const [savingTags, setSavingTags] = useState(false);
  const [editingTags, setEditingTags] = useState(false);
  const tagInputRef = useRef<HTMLInputElement | null>(null);

  const [recreating, setRecreating] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [confirmRecreate, setConfirmRecreate] = useState(false);

  // Which config section is currently in edit mode (view/edit pattern).
  const [editSection, setEditSection] = useState<'env' | 'ports' | 'limits' | null>(null);

  const selectedGitRepo = gitRepositories.find((repo) => repo.path === gitRepoPath) || gitRepositories[0] || null;

  const gitChangePath = (change: ProjectGitChange) => {
    const originalPath = change.originalPath;
    return (change.status.includes('R') || change.status.includes('C')) && originalPath
      ? `${originalPath} → ${change.path}`
      : change.path;
  };
  const gitAllPaths = selectedGitRepo?.changes.map((change) => change.path) ?? [];
  const gitPushBlockReason = selectedGitRepo
    ? !selectedGitRepo.upstream
      ? t('project.gitNoUpstream')
      : selectedGitRepo.behind > 0
        ? t('project.gitPullBeforePush')
        : selectedGitRepo.changes.length > 0
          ? t('project.gitCommitFirst')
          : selectedGitRepo.ahead === 0
            ? t('project.gitNothingToPush')
            : null
    : null;
  const gitPullBlockReason = selectedGitRepo
    ? !selectedGitRepo.upstream
      ? t('project.gitNoUpstream')
      : selectedGitRepo.changes.length > 0
        ? t('project.gitPullDirtyHint')
        : null
    : null;
  const gitBranchBlockReason = selectedGitRepo?.changes.length ? t('project.gitBranchDirtyHint') : null;
  const gitErrorMessage = (err: any, fallback: string) => {
    const keyByCode: Record<string, string> = {
      CLONE_AUTH_FAILED: 'gitCloneAuthFailed',
      CLONE_NETWORK_FAILED: 'gitCloneNetworkFailed',
      CLONE_REPOSITORY_NOT_FOUND: 'gitCloneNotFound',
      CLONE_TARGET_EXISTS: 'gitCloneTargetExists',
      CLONE_TIMEOUT: 'gitCloneTimeout',
      GIT_NO_REMOTE: 'gitNoRemote',
      GIT_REMOTE_AMBIGUOUS: 'gitRemoteAmbiguous',
      GIT_REMOTE_BRANCH_NOT_FOUND: 'gitRemoteBranchMissing',
      GIT_REMOTE_OPERATION_FAILED: 'gitRemoteOperationFailed',
      GIT_REMOTE_UNSUPPORTED: 'gitRemoteUnsupported',
      GIT_TIMEOUT: 'gitRemoteTimeout',
    };
    const key = typeof err?.code === 'string' ? keyByCode[err.code] : undefined;
    return key ? t(`project.${key}`) : fallback;
  };
  useEffect(() => {
    const gitSelN = selectedGitFiles.filter((p) => gitAllPaths.includes(p)).length;
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = gitSelN > 0 && gitSelN < gitAllPaths.length;
    }
  }, [selectedGitFiles, gitAllPaths]);
  const gitMessageNode = (
    <div class={`git-message${gitMsgTone ? ' ' + gitMsgTone : ''}`} role="status" aria-live="polite">{gitMsg}</div>
  );

  const refreshGitStatus = async (quiet = false): Promise<boolean> => {
    const requestId = ++gitRequestRef.current;
    setGitLoading(true);
    if (!quiet) setGitMessage(null);
    try {
      const { repositories } = await getProjectGit(slug);
      if (requestId !== gitRequestRef.current) return false;
      setGitRepositories(repositories);
      setGitRepoPath((current) => repositories.some((repo) => repo.path === current)
        ? current
        : (repositories[0]?.path ?? ''));
      setSelectedGitFiles([]);
      return true;
    } catch {
      if (requestId === gitRequestRef.current && !quiet) {
        setGitMessage(t('project.gitLoadFailed'), 'err');
      }
      return false;
    } finally {
      if (requestId === gitRequestRef.current) setGitLoading(false);
    }
  };

  const refreshGitCredentials = async () => {
    if (readOnly) return;
    try {
      const { credentials } = await getGitCredentials(slug);
      setGitCredentials(credentials);
    } catch {
      setGitCredentialError(true);
      setGitCredentialMessage(t('project.gitCredentialLoadFailed'));
    }
  };

  const fetchGitUpdates = async () => {
    if (!selectedGitRepo) return;
    setGitFetching(true);
    setGitMessage(null);
    try {
      const { remote } = await fetchProjectGit(slug, selectedGitRepo.path);
      setGitMessage(t('project.gitFetchSuccess', { remote }), 'ok');
      await refreshGitStatus(true);
    } catch (err) {
      setGitMessage(gitErrorMessage(err, t('project.gitFetchFailed')), 'err');
    } finally {
      setGitFetching(false);
    }
  };

  const pushGitChanges = async () => {
    if (!selectedGitRepo) return;
    setConfirmGitPush(false);
    setGitPushing(true);
    setGitMessage(null);
    try {
      await pushProjectGit(slug, selectedGitRepo.path);
      setGitMessage(t('project.gitPushSuccess', { branch: selectedGitRepo.branch || '' }), 'ok');
      void refreshGitStatus(true);
    } catch (err) {
      setGitMessage(gitErrorMessage(err, t('project.gitPushFailed')), 'err');
    } finally {
      setGitPushing(false);
    }
  };

  const runGitMutation = async <T,>(
    kind: NonNullable<typeof gitOperation>,
    operation: () => Promise<T>,
    successMessage: (result: T) => string,
    failureLabel: string,
  ) => {
    setGitWorking(true);
    setGitOperation(kind);
    setGitMessage(null);
    try {
      const result = await operation();
      setGitMessage(successMessage(result), 'ok');
      void refreshGitStatus(true);
    } catch (err) {
      setGitMessage(gitErrorMessage(err, failureLabel), 'err');
    } finally {
      setGitWorking(false);
      setGitOperation(null);
    }
  };

  const selectedUnstagedPaths = selectedGitRepo?.changes
    .filter((change) => change.unstaged && selectedGitFiles.includes(change.path))
    .map((change) => change.path) ?? [];
  const selectedStagedPaths = selectedGitRepo?.changes
    .filter((change) => change.staged && selectedGitFiles.includes(change.path))
    .map((change) => change.path) ?? [];

  const stageSelectedGitFiles = () => {
    if (!selectedGitRepo || !selectedUnstagedPaths.length) return;
    void runGitMutation(
      'stage',
      () => stageProjectGit(slug, selectedGitRepo.path, selectedUnstagedPaths),
      (result) => t('project.gitStageSuccess', { count: result.paths.length }),
      t('project.gitStageFailed'),
    );
  };

  const unstageSelectedGitFiles = () => {
    if (!selectedGitRepo || !selectedStagedPaths.length) return;
    void runGitMutation(
      'unstage',
      () => unstageProjectGit(slug, selectedGitRepo.path, selectedStagedPaths),
      (result) => t('project.gitUnstageSuccess', { count: result.paths.length }),
      t('project.gitUnstageFailed'),
    );
  };

  const commitGitChanges = () => {
    if (!selectedGitRepo || (!gitUseRepositoryIdentity && (!gitAuthor.trim() || !gitEmail.trim()))) return;
    void runGitMutation(
      'commit',
      () => commitProjectGit(
        slug,
        selectedGitRepo.path,
        gitCommitText,
        gitUseRepositoryIdentity ? '' : gitAuthor,
        gitUseRepositoryIdentity ? '' : gitEmail,
      ),
      (result) => {
        setGitCommitText('');
        return t('project.gitCommitSuccess', { commit: result.commit });
      },
      t('project.gitCommitFailed'),
    );
  };

  const pullGitChanges = () => {
    if (!selectedGitRepo) return;
    setConfirmGitPull(false);
    void runGitMutation(
      'pull',
      () => pullProjectGit(slug, selectedGitRepo.path),
      (result) => t('project.gitPullSuccess', { branch: result.branch }),
      t('project.gitPullFailed'),
    );
  };

  const changeGitBranch = (branch: string, create: boolean) => {
    if (!selectedGitRepo || !branch) return;
    void runGitMutation(
      create ? 'branch-create' : 'branch-switch',
      () => checkoutProjectGitBranch(slug, selectedGitRepo.path, branch, create),
      (result) => {
        if (create) setGitNewBranch('');
        return create
          ? t('project.gitBranchCreateSuccess', { branch: result.branch })
          : t('project.gitBranchSwitchSuccess', { branch: result.branch });
      },
      t('project.gitBranchFailed'),
    );
  };

  const trackRemoteGitBranch = () => {
    if (!selectedGitRepo || !gitRemoteBranch) return;
    const localBranch = gitRemoteBranch.slice(gitRemoteBranch.indexOf('/') + 1);
    void runGitMutation(
      'branch-switch',
      () => checkoutProjectGitBranch(slug, selectedGitRepo.path, localBranch, false, gitRemoteBranch),
      (result) => {
        setGitRemoteBranch('');
        return t('project.gitBranchSwitchSuccess', { branch: result.branch });
      },
      t('project.gitBranchFailed'),
    );
  };

  const saveGitCredentialForHost = async () => {
    if (!gitCredentialHost.trim() || !gitCredentialUsername.trim() || !gitCredentialPassword) return;
    setGitCredentialSaving(true);
    setGitCredentialMessage(null);
    setGitCredentialError(false);
    try {
      const { credential } = await saveGitCredential(
        slug,
        gitCredentialHost,
        gitCredentialUsername,
        gitCredentialPassword,
      );
      setGitCredentials((current) => [
        ...current.filter((item) => item.host !== credential.host),
        credential,
      ].sort((a, b) => a.host.localeCompare(b.host)));
      setGitCredentialHost('');
      setGitCredentialUsername('');
      setGitCredentialPassword('');
      setGitCredentialMessage(t('project.gitCredentialSaved', { host: credential.host }));
    } catch (err: any) {
      setGitCredentialError(true);
      setGitCredentialMessage(err?.message || t('project.gitCredentialSaveFailed'));
    } finally {
      setGitCredentialSaving(false);
    }
  };

  const removeGitCredentialForHost = async (host: string) => {
    setGitCredentialMessage(null);
    setGitCredentialError(false);
    try {
      await deleteGitCredential(slug, host);
      setGitCredentials((current) => current.filter((item) => item.host !== host));
      setGitCredentialMessage(t('project.gitCredentialRemoved', { host }));
    } catch (err: any) {
      setGitCredentialError(true);
      setGitCredentialMessage(err?.message || t('project.gitCredentialRemoveFailed'));
    }
  };

  useEffect(() => {
    setGitAuthor(gitAuthorName);
    setGitEmail(gitAuthorEmail);
    setGitUseRepositoryIdentity(true);
  }, [slug, gitAuthorName, gitAuthorEmail]);

  const visible = useDocumentVisible();
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Prefer liveStats from WebSocket; fall back to polling
  const effectiveStats = liveStats || stats;

  useEffect(() => {
    void refreshGitStatus();
    void refreshGitCredentials();
    return () => { gitRequestRef.current++; };
  }, [slug]);

  // Overview sections all render together; the quick-nav scrolls to one.
  // Reaching Git through the nav refreshes it, as the old exclusive tab did.
  const scrollToSection = (id: string) => {
    if (id === 'ov-git') {
      void refreshGitStatus();
      void refreshGitCredentials();
    }
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  useEffect(() => {
    if (project?.status !== 'running' || liveStats) {
      setStats(null);
      return;
    }
    let cancelled = false;
    const poll = () => {
      if (!visibleRef.current) return; // skip when hidden
      getProjectStats(slug)
        .then(({ stats: s }) => {
          if (!cancelled) setStats(s);
        })
        .catch(() => {});
    };
    poll();
    const t = setInterval(poll, 5000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [slug, project?.status, liveStats]);

  // Port-health check: 15s interval with overlap guard.
  // A changing hostPorts dependency re-runs this effect; an in-flight
  // ref prevents the previous poll from stacking.
  const portCheckInflight = useRef(0);
  useEffect(() => {
    if (!project?.hostPorts || Object.keys(project.hostPorts).length === 0) {
      setChecks(null);
      return;
    }
    let cancelled = false;
    const seq = ++portCheckInflight.current;
    const poll = () => {
      if (!visibleRef.current) return; // skip when hidden
      if (seq !== portCheckInflight.current) return; // superseded
      checkProjectPorts(slug)
        .then(({ checks: c }) => {
          if (!cancelled && seq === portCheckInflight.current) setChecks(c);
        })
        .catch(() => {});
    };
    poll();
    const t = setInterval(poll, 15000);
    return () => {
      cancelled = true;
      portCheckInflight.current++; // invalidate any in-flight
      clearInterval(t);
    };
  }, [slug, project?.hostPorts]);

  // When the tab becomes visible again, tick once immediately to catch up
  // on runtime stats + port health that may have changed while hidden.
  const prevVisible = useRef(visible);
  useEffect(() => {
    if (visible && !prevVisible.current) {
      if (project?.status === 'running' && !liveStats) {
        getProjectStats(slug).then(({ stats: s }) => setStats(s)).catch(() => {});
      }
      if (project?.hostPorts && Object.keys(project.hostPorts).length > 0) {
        checkProjectPorts(slug).then(({ checks: c }) => setChecks(c)).catch(() => {});
      }
    }
    prevVisible.current = visible;
  }, [visible]);

  useEffect(() => {
    let cancelled = false;
    getChatContext(slug)
      .then((c) => {
        if (!cancelled) setCtx(c);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    if (document.activeElement === envInputRef.current || envDirtyRef.current) return;
    setEnvText(Object.entries(envVars || {}).map(([k, v]) => `${k}=${v}`).join('\n'));
  }, [envVars]);

  useEffect(() => {
    if (document.activeElement === portsInputRef.current) return;
    setPortsText((project?.ports || []).join(', '));
  }, [project?.ports]);

  useEffect(() => {
    if (document.activeElement === cpuInputRef.current) return;
    setCpuText(project?.limits?.cpu || '');
  }, [project?.limits?.cpu]);

  useEffect(() => {
    if (document.activeElement === memInputRef.current) return;
    setMemText(project?.limits?.memory || '');
  }, [project?.limits?.memory]);

  useEffect(() => {
    if (tagsDirtyRef.current) return;
    setCurrentTags(project?.tags ? [...project.tags] : []);
  }, [project?.tags]);

  useEffect(() => {
    envDirtyRef.current = false;
    tagsDirtyRef.current = false;
  }, [slug]);

  const saveDescription = async () => {
    try {
      await updateProject(slug, { description: descText });
      setEditDesc(false);
      onChanged();
    } catch (err: any) {
      onError(err.message);
    }
  };

  const doClone = async () => {
    if (!cloneUrl.trim()) return;
    setCloning(true);
    setCloneMsg(null);
    try {
      const r = await cloneProject(slug, cloneUrl.trim(), cloneFullHistory);
      setCloneMsg(t('cfg.cloneOk', { target: r.target || t('cfg.cloneRoot') }));
      setCloneUrl('');
      onChanged();
    } catch (err) {
      setCloneMsg(gitErrorMessage(err, t('project.gitCloneFailed')));
    } finally {
      setCloning(false);
    }
    void refreshGitStatus(true);
  };

  const saveEnv = async () => {
    const env: Record<string, string> = {};
    const skipped: string[] = [];
    for (const raw of envText.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const eq = line.indexOf('=');
      const k = eq > 0 ? line.slice(0, eq).trim() : '';
      const v = eq > 0 ? line.slice(eq + 1).trim() : '';
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = v;
      else if (raw.trim()) skipped.push(line);
    }
    if (Object.keys(env).length === 0 && skipped.length > 0) {
      setEnvMsg(t('cfg.noValidEnv', { lines: skipped.join(' · ') }));
      return;
    }
    try {
      const r = await setProjectEnv(slug, env);
      const note = r.needsRecreate ? t('cfg.envSavedRecreate') : t('cfg.envSavedStart');
      setEnvMsg(skipped.length ? `${note} ${t('cfg.skipped', { lines: skipped.join(' · ') })}` : note);
      envDirtyRef.current = false;
      onChanged();
    } catch (err: any) {
      setEnvMsg(t('files.saveFail', { error: err.message }));
    }
  };

  const savePorts = async () => {
    if (savingPorts) return;
    const parsed = portsText
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '')
      .map(Number);
    if (parsed.length > 0 && parsed.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) {
      setPortsMsg(t('cfg.invalidPorts'));
      return;
    }
    setSavingPorts(true);
    try {
      const r = await setProjectPorts(slug, parsed);
      setPortsMsg(r.needsRecreate ? t('cfg.portsSavedRecreate') : t('cfg.portsSaved'));
      onChanged();
    } catch (err: any) {
      setPortsMsg(t('files.saveFail', { error: err.message }));
    } finally {
      setSavingPorts(false);
    }
  };

  const toggleServe = async () => {
    if (serving) return;
    setServing(true);
    try {
      const sel = servePort ?? project?.serve?.port ?? project?.ports?.[0];
      if (project?.serve?.enabled) {
        const r = await stopServe(slug);
        setServePort(r.serve.port);
      } else {
        const r = await startServe(slug, sel);
        setServePort(r.serve.port);
      }
      onChanged();
    } catch (err: any) {
      onError(err.message);
    } finally {
      setServing(false);
    }
  };

  // The backend serve.url embeds `localhost` — rebuild it from the real browser hostname so remote
  // deployments link the viewer's own host (hostPort is the published binding, port the fallback).
  const serveUrl = project?.serve?.active
    ? `http://${window.location.hostname}:${project.serve.hostPort ?? project.serve.port ?? ''}`
    : '';

  const copyServeUrl = async () => {
    if (!serveUrl) return;
    await copy(serveUrl);
    setServeCopied(true);
    setTimeout(() => setServeCopied(false), 2000);
  };

  const saveLimits = async () => {
    if (savingLimits) return;
    const limits = {
      cpu: cpuText.trim() || null,
      memory: memText.trim() || null,
    };
    setSavingLimits(true);
    setLimitsMsg(null);
    try {
      const r = await setProjectLimits(slug, limits);
      setLimitsMsg(
        r.needsRecreate
          ? t('cfg.limitsSavedRecreate')
          : limits.cpu || limits.memory
            ? t('cfg.limitsSaved')
            : t('cfg.limitsSavedRemoved'),
      );
      onChanged();
    } catch (err: any) {
      setLimitsMsg(t('files.saveFail', { error: err.message }));
    } finally {
      setSavingLimits(false);
    }
  };

  const saveTags = async () => {
    if (savingTags) return;
    setSavingTags(true);
    setTagsMsg(null);
    try {
      await updateProjectTags(slug, currentTags);
      setTagsMsg(t('files.savedOk'));
      setTimeout(() => setTagsMsg(null), 4000);
      tagsDirtyRef.current = false;
      setEditingTags(false);
      onChanged();
    } catch (err: any) {
      setTagsMsg(t('files.saveFail', { error: err.message }));
    } finally {
      setSavingTags(false);
    }
  };

  const addTag = (raw: string) => {
    const val = raw.trim().slice(0, 30);
    if (!val) {
      setTagInput('');
      return;
    }
    if (currentTags.some((t) => t.toLowerCase() === val.toLowerCase())) {
      setTagInput('');
      return;
    }
    if (currentTags.length >= 20) {
      setTagsMsg(t('cfg.maxTags'));
      setTimeout(() => setTagsMsg(null), 3000);
      return;
    }
    tagsDirtyRef.current = true;
    setCurrentTags([...currentTags, val]);
    setTagInput('');
  };

  const handleTagKeyDown = (e: any) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      e.preventDefault();
      addTag(tagInput);
    } else if (e.key === 'Backspace' && tagInput === '' && currentTags.length > 0) {
      removeTag(currentTags[currentTags.length - 1]);
    }
  };

  const removeTag = (tag: string) => {
    tagsDirtyRef.current = true;
    setCurrentTags(currentTags.filter((t) => t !== tag));
    tagInputRef.current?.focus();
  };

  const doRecreate = async () => {
    setRecreating(true);
    try {
      await recreateProject(slug);
      onChanged();
    } catch (err: any) {
      onError(err.message);
    } finally {
      setRecreating(false);
      setConfirmRecreate(false);
    }
  };

  const requestRecreate = () => {
    if (recreating) return;
    setConfirmRecreate(true);
  };

  const doDelete = async () => {
    if (confirmText !== slug) return;
    setDeleting(true);
    try {
      await deleteProject(slug);
      setLocation('/');
    } catch (err: any) {
      onError(err.message);
      setDeleting(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* clipboard unavailable */
    }
  };

  const copyPortUrl = async (url: string, priv: string) => {
    await copy(url);
    setCopiedPort(priv);
    setTimeout(() => setCopiedPort((p) => (p === priv ? null : p)), 2000);
  };

  const host = window.location.hostname;

  return (
    <div class="overview-stack overview">
      {/* ── At a glance ── */}
      <div class="glance-strip" role="group" aria-label={t('project.glanceLabel')}>
        <div class="glance-item">
          <span class="glance-k">{t('project.status')}</span>
          <span class="glance-v">
            <span class={`glance-dot ${project?.status || 'unknown'}`} />
            {t(`status.${project?.status || 'unknown'}`)}
            {effectiveStats?.running ? ` · ${t('project.up')} ${fmtUptime(effectiveStats.startedAt)}` : ''}
          </span>
        </div>
        <div class="glance-item">
          <span class="glance-k">{t('project.ports')}</span>
          <span class="glance-v mono">{project?.ports?.length ? project.ports.join(', ') : t('project.none')}</span>
        </div>
        {effectiveStats?.running && (
          <div class="glance-item">
            <span class="glance-k">CPU</span>
            <span class="glance-v">{effectiveStats.cpuPct}%</span>
          </div>
        )}
        {effectiveStats?.running && (
          <div class="glance-item">
            <span class="glance-k">{t('project.memory')}</span>
            <span class="glance-v">{fmtBytes(effectiveStats.memBytes)} / {fmtBytes(effectiveStats.memLimit)}</span>
          </div>
        )}
        <div class="glance-item">
          <span class="glance-k">{t('project.staticSite')}</span>
          <span class="glance-v">
            {project?.serve?.active
              ? <span class="glance-serve on">{t('project.live')} · :{project.serve.port}</span>
              : project?.serve?.enabled
                ? t('project.serveConfiguredShort')
                : t('project.siteOff')}
          </span>
        </div>
      </div>

      {/* ── Quick-nav ── */}
        <nav class="ov-nav" aria-label={t('misc.a11yOverviewNav')}>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-links')}>
            {t('project.secLinks')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-info')}>
            {t('project.secInfo')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-git')}>
            {t('project.secGit')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-config')}>
            {t('project.secConfig')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-ctx')}>
            {t('project.secCtx')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-runtime')}>
            {t('project.secRuntime')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-activity')}>
            {t('project.secActivity')}
          </button>
          <button type="button" class="ov-nav-btn" onClick={() => scrollToSection('ov-danger')}>
            {t('cfg.dangerTitle')}
          </button>
        </nav>

      {/* ── Links & health ── */}
      <div class="panel" id="ov-links">
        <h2 class="panel-title" style="display:flex;align-items:center;justify-content:space-between">
          <span>{t('project.secLinks')}</span>
          {checks && checks.length > 0 && (
            <span class="health-summary">
              {checks.filter((k) => k.status === 'open').length}/{checks.length} {t('project.open')}
            </span>
          )}
        </h2>
        {project?.ports && project.ports.length > 0 ? (
          <>
            {(() => {
              const hostEntries = Object.entries(project.hostPorts || {});
              return hostEntries.length > 0 ? (
                <div class="port-grid">
                  {hostEntries.map(([priv, pub]) => {
                    const served = project.serve?.active && project.serve.hostPort && Number(project.serve.port) === Number(priv);
                    const url = served ? `http://${host}:${project.serve!.hostPort}` : `http://${host}:${pub}`;
                    const check = checks?.find((c) => c.port === priv);
                    const copied = copiedPort === priv;
                    return (
                      <div key={priv} class={`port-link-row${served ? ' served' : ''}`}>
                        <a class="port-link" href={url} target="_blank" rel="noreferrer">
                          <span class="p-label">{served ? t('project.servedSite') : `${t('project.port')} ${priv}`}</span>
                          <span class="p-val">{host}:{served ? project.serve?.hostPort : pub}</span>
                        </a>
                        {served && <span class="served-badge"><Globe width={11} height={11} class="icon" /> {t('project.live')}</span>}
                        {check && (
                          <span class={`health-chip ${check.status}`}>
                            {check.status === 'open' ? `HTTP ${check.httpCode} · ${check.ms}ms` : check.status}
                          </span>
                        )}
                        <button class="btn-ghost sm icon-only" aria-label={t('project.copyUrlFor', { port: priv })} title={t('project.copy')} onClick={() => copyPortUrl(url, priv)}>
                          {copied ? <Check width={12} height={12} class="icon" /> : <Copy width={12} height={12} class="icon" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div class="empty-state" style="padding: 16px">
                  {project.hostPorts ? t('project.checkingBindings') : t('project.noBindings')}
                </div>
              );
            })()}

            {project && project.ports && project.ports.length > 0 && (
              <div class="serve-box" style="margin-top: 16px">
                <div class="serve-head">
                  <span class="serve-label">
                    <span class={`serve-dot ${project.serve?.active ? 'on' : project.serve?.enabled && project.serve?.error ? 'err' : ''}`} />
                    {t('project.staticSite')}
                  </span>
                  {!readOnly && (
                    <>
                      <select
                        class="modern-input mono"
                        style="max-width:110px"
                        aria-label={t('project.staticSite')}
                        value={project.serve?.enabled ? project.serve.port : servePort ?? project.serve?.port ?? project.ports[0]}
                        disabled={project.serve?.enabled || project.status !== 'running'}
                        title={project.serve?.enabled ? t('project.portFixedWhileServing') : t('project.pickServePort')}
                        onChange={(e: any) => setServePort(Number(e.target.value))}
                      >
                        {project.ports.map((p) => (
                          <option key={p} value={p}>:{p}</option>
                        ))}
                      </select>
                      <button
                        class="btn-primary sm serve-toggle"
                        onClick={toggleServe}
                        disabled={serving || project.status !== 'running'}
                      >
                        {serving ? (
                          <Loader2 width={12} height={12} class="icon spin" />
                        ) : project.serve?.enabled ? (
                          t('project.stopServer')
                        ) : (
                          t('project.startServer')
                        )}
                      </button>
                      {project.serve?.enabled && (
                        <button class="btn-ghost sm" title={t('project.copyUrlFor', { port: project.serve?.port ?? '' })} onClick={copyServeUrl}>
                          <Copy width={12} height={12} class="icon" />{serveCopied ? t('project.copied') : t('project.copy')}
                        </button>
                      )}
                    </>
                  )}
                </div>
                {project.serve?.enabled && (
                  <div class="serve-status" aria-live="polite">
                    {project.serve?.active ? (
                      <span class="serve-msg ok">{t('project.servingOn', { port: project.serve.port ?? 0 })}</span>
                    ) : project.serve?.error ? (
                      <span class="serve-msg err">{t('project.serveError', { error: project.serve.error })}</span>
                    ) : (
                      <span class="serve-msg">{t('project.serveConfigured')}</span>
                    )}
                  </div>
                )}
                {project.serve?.active && serveUrl && (
                  <div class="serve-url-row">
                    <a class="port-link" style="flex:1; min-width:0" href={serveUrl} target="_blank" rel="noreferrer">
                      <span class="p-val">{serveUrl}</span>
                    </a>
                  </div>
                )}
                {project.status !== 'running' && !project.serve?.enabled && (
                  <div class="ov-section-desc" style="margin-top: 8px">{t('project.serveNeedsStart')}</div>
                )}
              </div>
            )}
          </>
        ) : (
          <div class="empty-state" style="padding: 16px">{t('project.noPublishedPortsHint')}</div>
        )}

        {/* Published ports editing (moved into Links & health) */}
        <div class="ov-section" style="margin-top: 14px">
          <div class="ov-row-actions" style="align-items:center;gap:8px">
            <span class="ov-section-label" style="margin:0">{t('project.publishedPorts')}</span>
            {!readOnly && !editPortsOpen && (
              <button class="btn-ghost sm" onClick={() => setEditPortsOpen(true)}>{t('project.edit')}</button>
            )}
          </div>
          {editPortsOpen ? (
            <>
              <div class="ov-field" style="margin-top:8px">
                <input
                  class="modern-input mono"
                  style="flex:1"
                  aria-label={t('project.publishedPorts')}
                  aria-describedby="portsFormatHint"
                  placeholder={t('cfg.portsPlaceholder')}
                  value={portsText}
                  ref={portsInputRef}
                  onInput={(e: any) => setPortsText(e.target.value)}
                  onKeyDown={(e: any) => e.key === 'Enter' && savePorts()}
                />
                <span class="sr-only" id="portsFormatHint">{t('cfg.portsFormatHint')}</span>
              </div>
              <div class="ov-row-actions" style="margin-top:8px">
                <button class="btn-ghost sm" onClick={savePorts} disabled={savingPorts}>
                  {savingPorts ? t('project.saving') : t('project.savePorts')}
                </button>
                <button class="btn-ghost sm" onClick={() => { setEditPortsOpen(false); setPortsText((project?.ports || []).join(', ')); }}>{t('common.cancel')}</button>
                {portsMsg && <span class="dim" style="color: var(--text-3)" role={msgRole(portsMsg)}>{portsMsg}</span>}
              </div>
            </>
          ) : (
            !readOnly && (
              <div class="ov-value">
                {project?.ports && project.ports.length > 0 ? project.ports.join(', ') : <span class="ov-value-empty">{t('project.noPublishedPorts')}</span>}
              </div>
            )
          )}
        </div>

        {/* Tags (moved into Links & health) */}
        <div class="ov-section" style="margin-top: 14px">
          <div class="ov-row-actions" style="align-items:center;gap:8px">
            <span class="ov-section-label" style="margin:0">{t('project.tags')}</span>
            {!readOnly && !editingTags && (
              <button class="btn-ghost sm" onClick={() => setEditingTags(true)}>
                {currentTags.length > 0 ? t('project.edit') : t('project.add')}
              </button>
            )}
          </div>
          <div class="tag-editor">
            {currentTags.map((tg) => (
              <span class="tag-chip" key={tg}>
                {tg}
                {!readOnly && editingTags && (
                  <button type="button" class="tag-remove" aria-label={t('project.removeTag', { name: tg })} onClick={() => removeTag(tg)}>×</button>
                )}
              </span>
            ))}
            {!readOnly && editingTags && (
              <input
                class="tag-input"
                placeholder={t('project.addTag')}
                maxLength={30}
                value={tagInput}
                aria-label={t('project.addTag')}
                ref={tagInputRef}
                onInput={(e: any) => setTagInput(e.target.value)}
                onKeyDown={handleTagKeyDown}
              />
            )}
          </div>
          {!readOnly && editingTags ? (
            <div class="ov-row-actions" style="margin-top:8px">
              <button class="btn-ghost sm" onClick={saveTags} disabled={savingTags}>
                {savingTags ? t('project.saving') : t('project.saveTags')}
              </button>
              <button class="btn-ghost sm" onClick={() => { setEditingTags(false); setCurrentTags(project?.tags ? [...project.tags] : []); }}>{t('common.cancel')}</button>
              <span class="dim">{t('project.enterToAdd', { n: currentTags.length })}</span>
              {tagsMsg && <span class="dim" role={msgRole(tagsMsg)}>{tagsMsg}</span>}
            </div>
          ) : (
            (readOnly || currentTags.length === 0) && (
              <div class="ov-value" style="margin-top:4px">
                {currentTags.length > 0
                  ? currentTags.join(' · ')
                  : <span class="ov-value-empty">{t('project.noTags')} {readOnly ? '' : t('project.noTagsHint')}</span>}
              </div>
            )
          )}
        </div>

      </div>

      {/* ── Project info ── */}
      <div class="panel" id="ov-info">
        <h2 class="panel-title">{t('project.secInfo')}</h2>
          <div class="kv-list">
            <div class="kv">
              <span>{t('project.description')}</span>
              <div style="display:flex; gap:8px; align-items:flex-start; justify-content:flex-end; flex:1">
                {editDesc ? (
                  <>
                    <textarea
                      class="modern-input"
                      style="flex:1; resize:vertical; min-height:48px"
                      rows={3}
                      aria-label={t('project.description')}
                      value={descText}
                      onInput={(e: any) => setDescText(e.target.value)}
                      onKeyDown={(e: any) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') saveDescription(); if (e.key === 'Escape') { setEditDesc(false); setDescText(project?.description || ''); } }}
                    />
                    <div style="display:flex; gap:6px">
                      <button class="btn-primary sm" onClick={saveDescription}>{t('common.save')}</button>
                    </div>
                  </>
                ) : (
                  <>
                    <span style="text-align:right">{project?.description || '—'}</span>
                    <button class="btn-ghost sm" onClick={() => { setDescText(project?.description || ''); setEditDesc(true); }}>{t('project.edit')}</button>
                  </>
                )}
              </div>
            </div>
            <div class="kv">
              <span>{t('project.image')}</span>
              <b>{project?.image || 'wsd/workspace:latest'}</b>
            </div>
            <div class="kv">
              <span>{t('project.containerId')}</span>
              <div style="display:flex; gap:8px; align-items:center">
                <b class="mono">{project?.containerId ? project.containerId.slice(0, 12) : '—'}</b>
                {project?.containerId && (
                  <button class="btn-ghost sm" onClick={() => copy(project.containerId!)}>{t('project.copy')}</button>
                )}
              </div>
            </div>
                <div class="kv">
                  <span>{t('project.created')}</span>
                  <b>{project?.createdAt ? fmtTime(project.createdAt) : '—'}</b>
                </div>
                <div class="kv">
                  <span>{t('project.uptime')}</span>
                  <b>{effectiveStats?.running ? fmtUptime(effectiveStats.startedAt) : project?.status === 'running' ? '…' : t('project.stoppedLower')}</b>
                </div>
                </div>
        </div>

      {/* ── Git ── */}
      <div class="panel ov-git" id="ov-git">
        <h2 class="panel-title">{t('project.secGit')}</h2>
        <div class="git-panel">
          <div class="git-panel-head">
            <div class="git-panel-title">
              <GitBranch width={15} height={15} class="icon" />
              <h3>{t('project.gitChanges')}</h3>
            </div>
            <button
              type="button"
              class="btn-ghost sm icon-only"
              aria-label={t('project.gitRefresh')}
              title={t('project.gitRefresh')}
              onClick={() => void refreshGitStatus()}
              disabled={gitLoading || gitWorking || gitPushing || gitFetching}
            >
              {gitLoading
                ? <Loader2 width={14} height={14} class="icon spin" />
                : <RefreshCw width={14} height={14} class="icon" />}
            </button>
          </div>

          {gitLoading && gitRepositories.length === 0 ? (
            <>
              <div class="git-empty"><Loader2 width={14} height={14} class="icon spin" /> {t('project.gitLoading')}</div>
              {gitMessageNode}
            </>
          ) : gitRepositories.length === 0 ? (
            <>
              <div class="git-empty">
                {t('project.gitNoRepository')}
                {!readOnly && (
                  <button
                    type="button"
                    class="btn-ghost sm"
                    onClick={() => {
                      cloneUrlRef.current?.focus();
                      cloneUrlRef.current?.scrollIntoView({ block: 'nearest' });
                    }}
                  >
                    {t('project.gitCloneHere')}
                  </button>
                )}
              </div>
              {gitMessageNode}
            </>
          ) : (
            <>
              {gitRepositories.length > 1 && (
                <select
                  class="modern-input git-repo-select"
                  aria-label={t('project.gitRepository')}
                  value={selectedGitRepo?.path ?? ''}
                  onChange={(e: any) => {
                    setGitRepoPath(e.target.value);
                    setSelectedGitFiles([]);
                  }}
                >
                  {gitRepositories.map((repo) => (
                    <option key={repo.path} value={repo.path}>
                      {repo.path || t('project.gitWorkspaceRoot')}
                    </option>
                  ))}
                </select>
              )}
              {selectedGitRepo && (
                <>
                  <div class="git-branch-row">
                    <span class="git-branch-name">
                      <GitBranch width={12} height={12} class="icon" />
                      {selectedGitRepo.branch || t('project.gitDetached')}
                    </span>
                    {selectedGitRepo.upstream && (
                      <span class="git-upstream">{selectedGitRepo.upstream}</span>
                    )}
                    <span class={`git-change-count${selectedGitRepo.changes.length ? ' dirty' : ''}`}>
                      {selectedGitRepo.changes.length
                        ? t('project.gitChangedCount', { count: selectedGitRepo.changes.length })
                        : t('project.gitClean')}
                    </span>
                  </div>
                  {!readOnly && (
                    <div class="git-branch-tools">
                      {selectedGitRepo.branches.length > 0 && (
                        <select
                          class="modern-input"
                          aria-label={t('project.gitBranch')}
                          value={selectedGitRepo.branch ?? ''}
                          disabled={gitWorking || gitPushing || gitFetching || selectedGitRepo.changes.length > 0}
                          onChange={(e: any) => changeGitBranch(e.target.value, false)}
                        >
                          {!selectedGitRepo.branch && <option value="">{t('project.gitDetached')}</option>}
                          {selectedGitRepo.branches.map((branch) => (
                            <option key={branch} value={branch}>{branch}</option>
                          ))}
                        </select>
                      )}
                      {gitBranchBlockReason && <span class="git-status-note">{gitBranchBlockReason}</span>}
                      {selectedGitRepo.remoteBranches.length > 0 && (
                        <>
                          <select
                            class="modern-input"
                            aria-label={t('project.gitRemoteBranch')}
                            value={gitRemoteBranch}
                            disabled={gitWorking || gitPushing || gitFetching || selectedGitRepo.changes.length > 0}
                            onChange={(e: any) => setGitRemoteBranch(e.target.value)}
                          >
                            <option value="">{t('project.gitSelectRemoteBranch')}</option>
                            {selectedGitRepo.remoteBranches.map((branch) => (
                              <option key={branch} value={branch}>{branch}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            class="btn-ghost sm"
                            onClick={trackRemoteGitBranch}
                            disabled={gitWorking || gitPushing || gitFetching || selectedGitRepo.changes.length > 0 || !gitRemoteBranch}
                          >
                            <GitBranch width={13} height={13} class="icon" />
                            {t('project.gitTrackRemoteBranch')}
                          </button>
                        </>
                      )}
                      <input
                        class="modern-input"
                        aria-label={t('project.gitNewBranch')}
                        placeholder={t('project.gitNewBranch')}
                        value={gitNewBranch}
                        disabled={gitWorking || gitPushing || gitFetching || selectedGitRepo.changes.length > 0}
                        onInput={(e: any) => setGitNewBranch(e.target.value)}
                        onKeyDown={(e: any) => e.key === 'Enter' && changeGitBranch(gitNewBranch.trim(), true)}
                      />
                      <button
                        type="button"
                        class="btn-ghost sm"
                        onClick={() => changeGitBranch(gitNewBranch.trim(), true)}
                        disabled={gitWorking || gitPushing || gitFetching || selectedGitRepo.changes.length > 0 || !gitNewBranch.trim()}
                      >
                        {gitOperation === 'branch-create'
                          ? <Loader2 width={13} height={13} class="icon spin" />
                          : <GitBranch width={13} height={13} class="icon" />}
                        {gitOperation === 'branch-create' ? t('project.gitCreatingBranch') : t('project.gitCreateBranch')}
                      </button>
                    </div>
                  )}
                  <div class="git-status-row">
                    {selectedGitRepo.ahead > 0 && <span class="git-count ahead">{t('project.gitAhead', { count: selectedGitRepo.ahead })}</span>}
                    {selectedGitRepo.behind > 0 && <span class="git-count behind">{t('project.gitBehind', { count: selectedGitRepo.behind })}</span>}
                    {gitPushBlockReason && <span id="git-push-block-reason" class="git-status-note" title={gitPushBlockReason}>{gitPushBlockReason}</span>}
                    {gitPullBlockReason && <span class="git-status-note">{gitPullBlockReason}</span>}
                    {gitOperation === 'branch-switch' && <span class="git-status-note">{t('project.gitSwitchingBranch')}</span>}
                    {!readOnly && (
                      <>
                        <button
                          type="button"
                          class="btn-ghost sm"
                          onClick={() => void fetchGitUpdates()}
                          disabled={gitWorking || gitPushing || gitFetching}
                        >
                          {gitFetching
                            ? <Loader2 width={13} height={13} class="icon spin" />
                            : <Download width={13} height={13} class="icon" />}
                          {gitFetching ? t('project.gitFetching') : t('project.gitFetch')}
                        </button>
                        <button
                          type="button"
                          class="btn-ghost sm"
                          onClick={() => setConfirmGitPull(true)}
                          disabled={gitWorking || gitPushing || gitFetching || !selectedGitRepo.upstream || selectedGitRepo.changes.length > 0}
                        >
                          {gitOperation === 'pull'
                            ? <Loader2 width={13} height={13} class="icon spin" />
                            : <Download width={13} height={13} class="icon" />}
                          {gitOperation === 'pull' ? t('project.gitPulling') : t('project.gitPull')}
                        </button>
                        <button
                          type="button"
                          class="btn-primary sm git-push-button"
                          onClick={() => setConfirmGitPush(true)}
                          disabled={gitWorking || gitPushing || gitFetching || !selectedGitRepo.upstream || selectedGitRepo.ahead === 0 || selectedGitRepo.behind > 0}
                          aria-describedby={gitPushBlockReason ? 'git-push-block-reason' : undefined}
                        >
                          {gitPushing
                            ? <Loader2 width={13} height={13} class="icon spin" />
                            : <Upload width={13} height={13} class="icon" />}
                          {gitPushing ? t('project.gitPushing') : t('project.gitPush')}
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
              {gitMessageNode}
              {selectedGitRepo && (
                <>
                  {selectedGitRepo.changes.length > 0 && (
                    <>
                      {!readOnly && (
                        <div class="git-file-actions">
                          <label class="git-select-all">
                            <input
                              ref={selectAllRef}
                              type="checkbox"
                              aria-label={t('project.gitSelectAll')}
                              aria-describedby="git-selected-count"
                              checked={gitAllPaths.length > 0 && gitAllPaths.every((path) => selectedGitFiles.includes(path))}
                              disabled={gitWorking || gitPushing || gitFetching}
                              onChange={(e: any) => {
                                const checked = e.currentTarget.checked;
                                setSelectedGitFiles((current) => checked
                                  ? [...new Set([...current, ...gitAllPaths])]
                                  : current.filter((value) => !gitAllPaths.includes(value)));
                              }}
                            />
                            <span>{t('project.gitSelectAll')}</span>
                          </label>
                          <span id="git-selected-count" class="git-status-note">
                            {t('project.gitSelectedCount', { count: selectedGitFiles.length })}
                          </span>
                          <button
                            type="button"
                            class="btn-ghost sm"
                            onClick={stageSelectedGitFiles}
                            disabled={gitWorking || gitPushing || gitFetching || !selectedUnstagedPaths.length}
                          >
                            {gitOperation === 'stage'
                              ? <Loader2 width={13} height={13} class="icon spin" />
                              : <Check width={13} height={13} class="icon" />}
                            {gitOperation === 'stage' ? t('project.gitStaging') : t('project.gitStageSelected')}
                          </button>
                          <button
                            type="button"
                            class="btn-ghost sm"
                            onClick={unstageSelectedGitFiles}
                            disabled={gitWorking || gitPushing || gitFetching || !selectedStagedPaths.length}
                          >
                            {gitOperation === 'unstage'
                              ? <Loader2 width={13} height={13} class="icon spin" />
                              : <X width={13} height={13} class="icon" />}
                            {gitOperation === 'unstage' ? t('project.gitUnstaging') : t('project.gitUnstageSelected')}
                          </button>
                        </div>
                      )}
                      <ul class="git-file-list" role="list" aria-label={t('project.gitChanges')}>
                        {selectedGitRepo.changes.map((change) => (
                          <li key={`${change.status}:${change.path}`}>
                            <label class="git-file-row">
                              {!readOnly && (
                                <input
                                  type="checkbox"
                                  aria-label={t('project.gitSelectFile', { path: gitChangePath(change) })}
                                  checked={selectedGitFiles.includes(change.path)}
                                  disabled={gitWorking || gitPushing || gitFetching}
                                  onChange={(e: any) => {
                                    const checked = e.currentTarget.checked;
                                    setSelectedGitFiles((current) => checked
                                      ? [...current, change.path]
                                      : current.filter((value) => value !== change.path));
                                  }}
                                />
                              )}
                              <span class={`git-file-status ${
                                change.status.includes('?') || change.status.includes('A')
                                  ? 'status-added'
                                  : change.status.includes('D')
                                    ? 'status-deleted'
                                    : change.status.includes('M')
                                      ? 'status-modified'
                                      : 'status-changed'
                              }`}>{change.status}</span>
                              <code dir="ltr" title={gitChangePath(change)}>{gitChangePath(change)}</code>
                              {change.staged && <span class="git-file-state">{t('project.gitStaged')}</span>}
                              {change.unstaged && <span class="git-file-state">{t('project.gitUnstaged')}</span>}
                            </label>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {!readOnly && (
                    <div class="git-commit-box">
                      <label class="git-repo-identity">
                        <input
                          type="checkbox"
                          checked={gitUseRepositoryIdentity}
                          onChange={(e: any) => setGitUseRepositoryIdentity(e.currentTarget.checked)}
                          disabled={gitWorking || gitPushing || gitFetching}
                        />
                        <span>{t('project.gitUseRepositoryIdentity')}</span>
                      </label>
                      <div class="git-author-row">
                        <input
                          class="modern-input"
                          aria-label={t('project.gitAuthorName')}
                          placeholder={t('project.gitAuthorName')}
                          value={gitAuthor}
                          onInput={(e: any) => setGitAuthor(e.target.value)}
                          disabled={gitUseRepositoryIdentity || gitWorking || gitPushing || gitFetching}
                        />
                        <input
                          class="modern-input"
                          type="email"
                          aria-label={t('project.gitAuthorEmail')}
                          placeholder={t('project.gitAuthorEmail')}
                          value={gitEmail}
                          onInput={(e: any) => setGitEmail(e.target.value)}
                          disabled={gitUseRepositoryIdentity || gitWorking || gitFetching}
                        />
                      </div>
                      <div class="git-status-note">{t('project.gitAuthorHint')}</div>
                      <div class="git-commit-row">
                        <textarea
                          class="modern-input"
                          aria-label={t('project.gitCommitMessage')}
                          placeholder={t('project.gitCommitMessage')}
                          rows={2}
                          maxLength={5000}
                          value={gitCommitText}
                          onInput={(e: any) => setGitCommitText(e.target.value)}
                          onKeyDown={(e: any) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                              e.preventDefault();
                              commitGitChanges();
                            }
                          }}
                          disabled={gitWorking || gitPushing || gitFetching}
                        />
                        <button
                          type="button"
                          class="btn-primary sm"
                          onClick={commitGitChanges}
                          disabled={
                            gitWorking
                            || gitPushing
                            || gitFetching
                            || (!gitUseRepositoryIdentity && (!gitAuthor.trim() || !gitEmail.trim()))
                            || !selectedGitRepo.changes.some((change) => change.staged)
                            || !gitCommitText.trim()
                          }
                        >
                          {gitOperation === 'commit'
                            ? <Loader2 width={13} height={13} class="icon spin" />
                            : <Check width={13} height={13} class="icon" />}
                          {gitOperation === 'commit' ? t('project.gitCommitting') : t('project.gitCommit')}
                        </button>
                      </div>
                    </div>
                  )}
                  {selectedGitRepo.diff && (
                    <details class="git-diff">
                      <summary>{t('project.gitViewDiff')}</summary>
                      <pre>{selectedGitRepo.diff}</pre>
                      {selectedGitRepo.diffTruncated && <span class="git-status-note">{t('project.gitDiffTruncated')}</span>}
                    </details>
                  )}
                  {!selectedGitRepo.diff && selectedGitRepo.changes.length > 0 && (
                    <div class="git-status-note">{t('project.gitNoTextDiff')}</div>
                  )}
                </>
              )}
            </>
          )}

          {!readOnly && (
            <details class="git-credentials">
              <summary><KeyRound width={14} height={14} class="icon" /> {t('project.gitCredentialsTitle')}</summary>
              <p class="git-status-note">{t('project.gitCredentialsHint')}</p>
              {gitCredentials.length > 0 ? (
                <ul class="git-credential-list" role="list">
                  {gitCredentials.map((credential) => (
                    <li key={credential.host}>
                      <span><b>{credential.host}</b><small>{credential.username}</small></span>
                      <button
                        type="button"
                        class="btn-ghost sm icon-only danger-icon"
                        aria-label={t('project.gitCredentialRemove', { host: credential.host })}
                        title={t('project.gitCredentialRemove', { host: credential.host })}
                        onClick={() => void removeGitCredentialForHost(credential.host)}
                        disabled={gitCredentialSaving}
                      >
                        <Trash2 width={13} height={13} class="icon" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div class="git-status-note">{t('project.gitNoCredentials')}</div>
              )}
              <div class="git-credential-form">
                <input
                  class="modern-input"
                  aria-label={t('project.gitCredentialHost')}
                  placeholder={t('project.gitCredentialHost')}
                  autoComplete="url"
                  value={gitCredentialHost}
                  onInput={(e: any) => setGitCredentialHost(e.target.value)}
                  disabled={gitCredentialSaving}
                />
                <input
                  class="modern-input"
                  aria-label={t('project.gitCredentialUsername')}
                  placeholder={t('project.gitCredentialUsername')}
                  autoComplete="username"
                  value={gitCredentialUsername}
                  onInput={(e: any) => setGitCredentialUsername(e.target.value)}
                  disabled={gitCredentialSaving}
                />
                <input
                  class="modern-input"
                  type="password"
                  aria-label={t('project.gitCredentialToken')}
                  placeholder={t('project.gitCredentialToken')}
                  autoComplete="new-password"
                  value={gitCredentialPassword}
                  onInput={(e: any) => setGitCredentialPassword(e.target.value)}
                  disabled={gitCredentialSaving}
                />
                <button
                  type="button"
                  class="btn-ghost sm"
                  onClick={() => void saveGitCredentialForHost()}
                  disabled={gitCredentialSaving || !gitCredentialHost.trim() || !gitCredentialUsername.trim() || !gitCredentialPassword}
                >
                  {gitCredentialSaving
                    ? <Loader2 width={13} height={13} class="icon spin" />
                    : <Check width={13} height={13} class="icon" />}
                  {gitCredentialSaving ? t('project.gitCredentialSaving') : t('project.gitCredentialSave')}
                </button>
              </div>
              {gitCredentialMessage && (
                <div class={`git-message${gitCredentialError ? ' err' : ' ok'}`} role="status" aria-live="polite">
                  {gitCredentialMessage}
                </div>
              )}
            </details>
          )}
          <div class="git-clone">
            <div>
              <div class="ov-section-label">{t('project.cloneFromGit')}</div>
              <div class="ov-section-desc">{t('project.cloneDesc')}</div>
            </div>
            {readOnly ? (
              <div class="git-status-note">{t('project.viewerReadOnly')}</div>
            ) : (
              <div class="ov-field git-clone-row">
                <input
                  ref={cloneUrlRef}
                  class="modern-input"
                  aria-label={t('project.cloneFromGit')}
                  placeholder={t('project.gitCloneUrlPlaceholder')}
                  value={cloneUrl}
                  onInput={(e: any) => setCloneUrl(e.target.value)}
                  onKeyDown={(e: any) => e.key === 'Enter' && void doClone()}
                />
                <button class="btn-ghost sm" onClick={() => void doClone()}                 disabled={cloning || gitWorking || gitPushing || gitFetching || !cloneUrl.trim()}>
                  {cloning
                    ? <Loader2 width={13} height={13} class="icon spin" />
                    : <GitBranch width={13} height={13} class="icon" />}
                  {cloning ? t('project.cloning') : t('project.clone')}
                </button>
                <label class="git-history-option">
                  <input
                    type="checkbox"
                    checked={cloneFullHistory}
                    onChange={(e: any) => setCloneFullHistory(e.currentTarget.checked)}
                    disabled={cloning}
                  />
                  <span>{t('project.gitFullHistory')}</span>
                </label>
              </div>
            )}
            <div class="git-message" role="status" aria-live="polite">{cloneMsg ?? ''}</div>
          </div>
        </div>
      </div>

        {/* ── Runtime ── */}
        <div class="panel" id="ov-runtime">
          <h2 class="panel-title">{t('project.runtime')}</h2>
          {effectiveStats?.running ? (
            <div class="ov-stat-grid">
              <div class="ov-stat">
                <div class="ov-stat-label">CPU</div>
                <div class="ov-stat-value">{effectiveStats.cpuPct}%</div>
                <div class="stat-bar" style="margin-top:8px"><div class="stat-fill" style={`width: ${Math.min(100, effectiveStats.cpuPct)}%`} /></div>
              </div>
              <div class="ov-stat">
                <div class="ov-stat-label">{t('project.memory')}</div>
                <div class="ov-stat-value">{fmtBytes(effectiveStats.memBytes)}</div>
                <div class="ov-stat-sub">{t('project.of')} {fmtBytes(effectiveStats.memLimit)} · {effectiveStats.memPct}%</div>
                <div class="stat-bar" style="margin-top:8px"><div class="stat-fill" style={`width: ${Math.min(100, effectiveStats.memPct)}%`} /></div>
              </div>
            </div>
          ) : (
            <div class="empty-state" style="padding: 24px">{t('project.projectIs', { status: t(`status.${project?.status || 'unknown'}`) })} {t('project.startToSeeRuntime')}</div>
          )}

          </div>

        {/* ── AI context ── */}
          <div class="panel" id="ov-ctx">
          <h2 class="panel-title">{t('project.aiContext')}</h2>
          <div class="kv-list">
            <div class="kv">
              <span>{t('project.index')}</span>
              <b>
                {ctx?.indexStats
                  ? t('project.filesChunks', { files: ctx.indexStats.files, chunks: ctx.indexStats.chunks })
                  : t('project.building')}
              </b>
            </div>
            <div class="kv">
              <span>{t('project.budget')}</span>
              <b>~24 KB</b>
            </div>
          </div>
          <div class="kv" style="gap:10px; margin-top:10px">
            <button class="btn-ghost sm" onClick={() => setCtxOpen(!ctxOpen)}>{ctxOpen ? t('project.hidePreview') : t('project.preview')}</button>
          </div>
          {ctxOpen && (
            <div class="ctx-preview mono scrollbar" style="margin-top:10px">{ctx?.text || t('project.loadingContext')}</div>
          )}
        </div>

        {/* ── Configuration ── */}
        <div class="panel" id="ov-config">
          <h2 class="panel-title">{t('project.secConfig')}</h2>

          <div class="ov-section">
            <h3 class="ov-section-label">{t('project.envVars')}</h3>
            {editSection === 'env' ? (
              <>
                <textarea
                  class="modern-input mono"
                  style="width:100%; resize:vertical; min-height:96px"
                  placeholder={t('cfg.envPlaceholder')}
                  value={envText}
                  aria-label={t('project.envVars')}
                  aria-describedby="envFormatHint"
                  ref={envInputRef}
                  onInput={(e: any) => { envDirtyRef.current = true; setEnvText(e.target.value); }}
                />
                <span class="sr-only" id="envFormatHint">{t('cfg.envFormatHint')}</span>
                <div class="ov-row-actions">
                  <button class="btn-primary sm" onClick={saveEnv}>{t('project.saveEnv')}</button>
                  <button class="btn-ghost sm" onClick={() => {
                    envDirtyRef.current = false;
                    setEnvText(Object.entries(envVars || {}).map(([k, v]) => `${k}=${v}`).join('\n'));
                    setEditSection(null);
                  }}>{t('common.cancel')}</button>
                  {envMsg && <span class="dim" style="color: var(--text-3)" role={msgRole(envMsg)}>{envMsg}</span>}
                </div>
              </>
            ) : (
              <>
                {Object.keys(envVars || {}).length > 0 ? (
                  <div class="ov-env-view">
                    {Object.entries(envVars || {}).map(([k, v]) => (
                      <span class="ov-env-chip" key={k}>{k}={v}</span>
                    ))}
                  </div>
                ) : (
                  <div class="ov-value ov-value-empty">{t('project.noEnvVars')}</div>
                )}
                <div class="ov-row-actions">
                  {!readOnly && <button class="btn-ghost sm" onClick={() => setEditSection('env')}>{t('project.edit')}</button>}
                </div>
              </>
            )}
          </div>

          <div class="ov-section">
            <h3 class="ov-section-label">{t('cfg.limits')}</h3>
            {editSection === 'limits' ? (
              <>
                <div class="ov-field">
                  <input
                    class="modern-input mono"
                    style="flex:1; min-width:120px"
                    aria-label={t('cfg.cpuLimit')}
                    placeholder={t('cfg.cpuPlaceholder')}
                    value={cpuText}
                    ref={cpuInputRef}
                    onInput={(e: any) => setCpuText(e.target.value)}
                    onKeyDown={(e: any) => e.key === 'Enter' && saveLimits()}
                  />
                  <input
                    class="modern-input mono"
                    style="flex:1; min-width:120px"
                    aria-label={t('cfg.memLimit')}
                    placeholder={t('cfg.memPlaceholder')}
                    value={memText}
                    ref={memInputRef}
                    onInput={(e: any) => setMemText(e.target.value)}
                    onKeyDown={(e: any) => e.key === 'Enter' && saveLimits()}
                  />
                </div>
                <div class="ov-row-actions">
                  <button class="btn-ghost sm" onClick={saveLimits} disabled={savingLimits}>
                    {savingLimits ? t('project.saving') : t('cfg.saveLimits')}
                  </button>
                  <button class="btn-ghost sm" onClick={() => setEditSection(null)}>{t('common.cancel')}</button>
                  {!limitsPending(project) && limitsMsg && <span class="dim" style="color: var(--text-3)" role={msgRole(limitsMsg)}>{limitsMsg}</span>}
                </div>
              </>
            ) : (
              <>
                <div class="ov-value">
                  {project?.limits?.cpu || project?.limits?.memory
                    ? `${project.limits.cpu ? `${t('cfg.cpu')} ${project.limits.cpu}` : t('cfg.noCpu')}${project.limits.memory ? ` · ${t('cfg.ram')} ${fmtMem(project.limits.memory)}` : ` · ${t('cfg.noMem')}`}`
                    : <span class="ov-value-empty">{t('cfg.noLimits')}</span>}
                </div>
                {limitsPending(project) && (
                  <div class="ov-pending">
                    <Loader2 width={13} height={13} class="icon spin" />
                    {t('cfg.pendingLine', {
                      current: `${fmtCpu(project?.liveLimits?.cpu) || t('cfg.noCpu')}${project?.liveLimits?.memory ? ` / ${fmtMem(project.liveLimits.memory)}` : ` / ${t('cfg.noMemLimit')}`}`,
                    })}
                  </div>
                )}
                <div class="ov-row-actions">
                  {!readOnly && <button class="btn-ghost sm" onClick={() => setEditSection('limits')}>{t('project.edit')}</button>}
                </div>
              </>
            )}
          </div>

          <div class="ov-section">
            <h3 class="ov-section-label">{t('cfg.containerActions')}</h3>
            <div class="ov-row-actions">
              <button class="btn-ghost sm" onClick={requestRecreate} disabled={recreating}>
                {recreating ? t('cfg.recreating') : t('cfg.recreate')}
              </button>
              {envMsg && <span class="dim" style="color: var(--text-3)" role={msgRole(envMsg)}>{envMsg}</span>}
            </div>
          </div>
        </div>

        <ConfirmModal
          open={confirmGitPush}
          danger={false}
          title={t('project.gitPushConfirmTitle')}
          message={t('project.gitPushConfirmMessage', {
            branch: selectedGitRepo?.branch || '',
            upstream: selectedGitRepo?.upstream || '',
          })}
          confirmLabel={t('project.gitPush')}
          loading={gitPushing}
          onConfirm={pushGitChanges}
          onCancel={() => setConfirmGitPush(false)}
        />
        <ConfirmModal
          open={confirmGitPull}
          danger={false}
          loading={gitWorking}
          title={t('project.gitPullConfirmTitle')}
          message={t('project.gitPullConfirmMessage', {
            branch: selectedGitRepo?.branch || '',
            upstream: selectedGitRepo?.upstream || '',
          })}
          confirmLabel={t('project.gitPull')}
          onConfirm={pullGitChanges}
          onCancel={() => setConfirmGitPull(false)}
        />

        {/* ── Activity ── */}
        <div class="panel" id="ov-activity">
          <h2 class="panel-title">{t('misc.activityTitle')}</h2>
          {project?.activity && project.activity.length > 0 ? (
            <ul class="activity-list">
              {project.activity.slice().reverse().slice(0, 15).map((a, i) => (
                <li class="activity-row" key={i}>
                  <span class="activity-dot-wrap">
                    <span class={`activity-dot ${a.action}`} />
                    <span class="activity-act">{fmtAction(a.action)}</span>
                  </span>
                  <time class="activity-at" datetime={a.at} aria-label={new Date(a.at).toLocaleString()}>{t('act.ago', { t: relTime(a.at) })}</time>
                </li>
              ))}
            </ul>
          ) : (
            <div class="empty-state" style="padding: 24px">{t('act.emptyFeed')}</div>
          )}
        </div>

        {/* ── Danger zone ── */}
        <div class="panel danger-zone" id="ov-danger">
          <h2 class="panel-title" style="color: var(--red)">{t('cfg.dangerTitle')}</h2>
        <div class="danger-desc">
          <TriangleAlert width={14} height={14} class="icon" />
          <span>{t('cfg.dangerDesc')}</span>
        </div>
        {readOnly ? (
          <div class="ov-value ov-value-empty">{t('cfg.viewerDelete')}</div>
        ) : (
          <div class="danger-confirm">
            <input
              class="modern-input"
              aria-label={t('cfg.typeSlugAria', { slug })}
              placeholder={t('cfg.typeSlug', { slug })}
              value={confirmText}
              onInput={(e: any) => setConfirmText(e.target.value)}
            />
            <button class="btn-danger sm" onClick={doDelete} disabled={confirmText !== slug || deleting}>
              {deleting ? <Loader2 width={12} height={12} class="icon spin" /> : null}
              {deleting ? t('cfg.deleting') : t('cfg.deleteProject')}
            </button>
          </div>
        )}
        </div>

      <ConfirmModal
        open={confirmRecreate}
        danger
        loading={recreating}
        title={t('cfg.recreateTitle', { slug })}
        message={t('cfg.recreateMessage')}
        confirmLabel={t('cfg.recreateConfirm')}
        onConfirm={doRecreate}
        onCancel={() => { if (!recreating) setConfirmRecreate(false); }}
      />
    </div>
  );
}

// ── Files ─────────────────────────────────────────────────────
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'tif', 'tiff']);
const isImagePath = (p: string) => {
  const ext = p.toLowerCase().split('.').pop() || '';
  return IMAGE_EXTS.has(ext);
};

/** Professional type icon for a file/dir name: folder / image / code / json / archive / text / plain. */
function fileTypeMeta(name: string, type: FileEntry['type']): { Icon: any; color: string } {
  if (type === 'dir') return { Icon: Folder, color: 'var(--blue)' };
  // A link gets its own icon, never the target's file-type icon: reading through
  // it is refused server-side, so colouring it as the target would advertise a
  // capability the row does not have. Delete is the only operation offered.
  if (type === 'link') return { Icon: Link2, color: 'var(--yellow)' };
  const ext = (name.toLowerCase().split('.').pop() || '').trim();
  if (IMAGE_EXTS.has(ext)) return { Icon: FileImage, color: '#a78bfa' };
  // Deliberately not --yellow: a link resolves to the same --yellow, and the two
  // must stay distinguishable in the type-icon column.
  if (ext === 'json' || ext === 'jsonc' || ext === 'yaml' || ext === 'yml' || ext === 'toml') return { Icon: FileJson, color: '#eab308' };
  if (['zip', 'gz', 'tar', 'tgz', 'rar', '7z', 'bz2', 'xz'].includes(ext)) return { Icon: FileArchive, color: '#fb923c' };
  if (['js', 'jsx', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'c', 'cpp', 'h', 'hpp', 'java', 'cs', 'php', 'sh', 'bash', 'sql', 'html', 'css', 'scss', 'vue', 'svelte', 'astro', 'swift', 'kt', 'wasm'].includes(ext)) return { Icon: FileCode, color: '#38bdf8' };
  if (['md', 'markdown', 'txt', 'log', 'csv', 'yml', 'rst', 'rtf'].includes(ext)) return { Icon: FileText, color: '#4ade80' };
  return { Icon: FileText, color: 'var(--text-3)' };
}

function FilesPanel({ slug, readOnly }: { slug: string; readOnly?: boolean }) {
  const { t } = useI18n();
  const [cwd, setCwd] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [meta, setMeta] = useState<{ fileCount: number; totalBytes: number; truncated?: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [previewName, setPreviewName] = useState('');
  const [editContent, setEditContent] = useState<string | null>(null);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgLoading, setImgLoading] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<{
    name: string;
    type: FileEntry['type'];
    index: number;
  } | null>(null);
  const [showNewFile, setShowNewFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const previewCardRef = useRef<HTMLDivElement | null>(null);
  const fileListRef = useRef<HTMLDivElement | null>(null);
  const openerFocusRef = useRef<HTMLElement | null>(null);
  const discardAfterRef = useRef<(() => void) | null>(null);
  const [pendingDiscard, setPendingDiscard] = useState(false);
  // Row index the keyboard was on before a delete, so focus can be restored to
  // the row that took its place (the trigger button unmounts with its row).
  const pendingRowFocusRef = useRef<number | null>(null);
  const [listMsg, setListMsg] = useState('');
  // aria-live only announces a node whose content CHANGED, so a second delete
  // that yields the SAME sentence announced nothing (0 DOM mutations). Clear
  // first, then set the message on the next macrotask — two renders, two
  // announcements. A macrotask (setTimeout), not queueMicrotask: React/Preact
  // batch those into one render, so the clear never reaches the DOM. Not rAF
  // either: it never fires in a background tab, so the announcement would be
  // lost there.
  const listMsgTimerRef = useRef<number | null>(null);
  const announceListMsg = (m: string) => {
    if (listMsgTimerRef.current !== null) window.clearTimeout(listMsgTimerRef.current);
    setListMsg('');
    listMsgTimerRef.current = window.setTimeout(() => {
      listMsgTimerRef.current = null;
      setListMsg(m);
    }, 60);
  };
  useEffect(() => () => {
    if (listMsgTimerRef.current !== null) window.clearTimeout(listMsgTimerRef.current);
  }, []);

  // Live mirrors for the window keydown handler — the effect's [preview] deps
  // would otherwise read stale state and either skip the unsaved-changes
  // prompt after typing or fire during a sibling ConfirmModal.
  const previewRef = useRef<FilePreview | null>(null);
  const editContentRef = useRef<string | null>(null);
  const savingFileRef = useRef(false);
  const pendingDiscardRef = useRef(false);
  const confirmDeleteFileRef = useRef(false);
  previewRef.current = preview;
  editContentRef.current = editContent;
  savingFileRef.current = savingFile;
  pendingDiscardRef.current = pendingDiscard;
  confirmDeleteFileRef.current = !!confirmDeleteFile;

  const imgUrlRef = useRef<string | null>(null);
  const setImgUrlSafe = (url: string | null) => {
    if (imgUrlRef.current && imgUrlRef.current !== url) URL.revokeObjectURL(imgUrlRef.current);
    imgUrlRef.current = url;
    setImgUrl(url);
  };

  useEffect(() => () => {
    if (imgUrlRef.current) URL.revokeObjectURL(imgUrlRef.current);
  }, []);
  useEffect(() => {
    if (showNewFile && newFileInputRef.current) newFileInputRef.current.focus();
  }, [showNewFile]);

  useEffect(() => {
    if (renaming && renameInputRef.current) renameInputRef.current.focus();
  }, [renaming]);

  const popupCloseRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!preview) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    popupCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Sibling ConfirmModals (discard / file delete) own Escape + Tab while
      // open — step aside so their window handlers run unopposed.
      if (pendingDiscardRef.current || confirmDeleteFileRef.current) return;
      if (e.key === 'Escape') { closePreview(); return; }
      if (e.key !== 'Tab' || !previewCardRef.current) return;
      const nodes = previewCardRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const act = document.activeElement;
      if (!previewCardRef.current.contains(act)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && act === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && act === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [preview]);

  const load = async (dir: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const l = await listProjectFiles(slug, dir || undefined);
      if (seq !== loadSeqRef.current) return;
      setEntries(l.entries);
      setMeta({ fileCount: l.fileCount, totalBytes: l.totalBytes, truncated: l.truncated });
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      setError(err.message);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(cwd);
  }, [cwd, slug]);

  const crumbs = cwd ? cwd.split('/') : [];

  const openFile = async (name: string) => {
    const p = cwd ? `${cwd}/${name}` : name;
    const ae = document.activeElement;
    openerFocusRef.current = ae instanceof HTMLElement && ae !== document.body ? ae : null;
    try {
      const fp = await getProjectFile(slug, p);
      setPreview(fp);
      setPreviewName(p);
      // P0 fix: never open a truncated preview for editing — saving it would
      // overwrite the whole file with ~200KB of cut-off text + the truncation
      // marker. Truncated files stay read-only.
      setEditContent(fp.binary || fp.truncated ? null : fp.content);
      setFileMsg(null);
      setImgUrlSafe(null);
      if (fp.binary && isImagePath(p)) {
        setImgLoading(true);
        try {
          const blob = await fetchProjectFileRaw(slug, p);
          setImgUrlSafe(URL.createObjectURL(blob));
        } catch (err: any) {
          setFileMsg(t('files.imgLoadFail', { error: err.message }));
        } finally {
          setImgLoading(false);
        }
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  const downloadFile = async (name: string) => {
    const p = cwd ? `${cwd}/${name}` : name;
    try {
      const blob = await fetchProjectFileRaw(slug, p, true);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = p.split('/').pop() || 'download';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const doClosePreview = () => {
    setImgUrlSafe(null);
    setPreview(null);
    setPreviewName('');
    setEditContent(null);
    setFileMsg(null);
    if (openerFocusRef.current && openerFocusRef.current.isConnected) {
      try { openerFocusRef.current.focus(); } catch { /* noop */ }
    }
    openerFocusRef.current = null;
  };

  const closePreview = (after?: () => void) => {
    // Don't drop the modal while a save is in flight — the result (ok/fail
    // message) must stay visible; the save completes in milliseconds.
    if (savingFileRef.current) return;
    const dirty = previewRef.current && editContentRef.current !== null && editContentRef.current !== previewRef.current.content && !savingFileRef.current;
    if (dirty) {
      discardAfterRef.current = after || null;
      setPendingDiscard(true);
      return;
    }
    discardAfterRef.current = null;
    doClosePreview();
    after?.();
  };

  const confirmDiscard = () => {
    if (savingFileRef.current) return;
    const after = discardAfterRef.current;
    discardAfterRef.current = null;
    setPendingDiscard(false);
    doClosePreview();
    after?.();
  };

  const cancelDiscard = () => {
    discardAfterRef.current = null;
    setPendingDiscard(false);
  };

  const saveFile = async () => {
    if (readOnly || !preview || editContent === null) return;
    savingFileRef.current = true;
    setSavingFile(true);
    setFileMsg(null);
    try {
      await saveProjectFile(slug, previewName, editContent);
      const saved = editContent;
      // Sync the "last saved" baseline so a later close never re-prompts and
      // the unsaved chip clears — mirrors updated synchronously too, so even
      // an immediate close in the same frame reads a clean baseline.
      if (previewRef.current) previewRef.current = { ...previewRef.current, content: saved };
      editContentRef.current = saved;
      setPreview((p) => (p ? { ...p, content: saved } : p));
      setFileMsg(t('files.savedOk'));
      setTimeout(() => setFileMsg(null), 4000);
    } catch (err: any) {
      setFileMsg(t('files.saveFail', { error: err.message }));
    } finally {
      savingFileRef.current = false;
      setSavingFile(false);
    }
  };

  const newFile = () => setShowNewFile(true);

  const submitNewFile = () => {
    const clean = newFileName.trim().replace(/^\/+/, '');
    if (!clean) return;
    setPreview({ content: '', truncated: false, size: 0, binary: false });
    setPreviewName(cwd ? `${cwd}/${clean}` : clean);
    setEditContent('');
    setFileMsg(null);
    setNewFileName('');
    setShowNewFile(false);
  };

  const startRename = (name: string) => {
    setRenaming(name);
    setRenameValue(name);
  };

  const doRename = async (name: string) => {
    const nn = renameValue.trim();
    setRenaming(null);
    setRenameValue('');
    if (!nn || nn === name) return;
    const p = cwd ? `${cwd}/${name}` : name;
    const to = cwd ? `${cwd}/${nn.replace(/^\/+/, '')}` : nn.replace(/^\/+/, '');
    try {
      await renameProjectPath(slug, p, to);
      if (previewName === p) setPreviewName(to);
      load(cwd);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const remove = async (name: string) => {
    const idx = entries.findIndex((x) => x.path === name);
    const found = entries[idx];
    if (!found) return;
    setConfirmDeleteFile({ name, type: found.type, index: idx });
  };

  const runRemoveFile = async () => {
    const target = confirmDeleteFile;
    if (!target) return;
    const name = target.name;
    const p = cwd ? `${cwd}/${name}` : name;
    setConfirmDeleteFile(null);
    try {
      // The server answers with the kind it actually removed, so the live-region
      // announcement never guesses from a stale listing.
      const res = await deleteProjectFile(slug, p);
      if (previewName === p) {
        setPreview(null);
        setPreviewName('');
        setEditContent(null);
        setFileMsg(null);
      }
      pendingRowFocusRef.current = target.index;
      announceListMsg(
        res.type === 'link' ? t('files.removedLink') : res.type === 'dir' ? t('files.removedDir') : t('files.removedFile')
      );
      load(cwd);
    } catch (err: any) {
      pendingRowFocusRef.current = null;
      setError(err.message);
    }
  };

  // Focus restoration after a delete: ConfirmModal only restores its trigger
  // while that trigger is connected, and the trigger IS the row's button — which
  // unmounts with the row it deleted. Land on the row now at the same index
  // (clamped), or on the list itself when the listing went empty.
  useEffect(() => {
    const idx = pendingRowFocusRef.current;
    if (idx === null) return;
    pendingRowFocusRef.current = null;
    const list = fileListRef.current;
    if (!list) return;
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-file-row]'));
    const target = rows[Math.min(idx, rows.length - 1)];
    (target ?? list).focus();
  }, [entries]);

  const doUpload = async (files: File[]) => {
    if (files.length === 0) return;
    setUploading(true);
    setUploadMsg(null);
    try {
      const { files: saved } = await uploadFiles(slug, files, cwd || undefined);
      setUploadMsg(cwd ? t('files.uploaded', { n: saved.length, dir: cwd }) : t('files.uploadedRoot', { n: saved.length }));
      load(cwd);
    } catch (err: any) {
      setUploadMsg(t('files.uploadFail', { error: err.message }));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div class="files-panel">
      <h2 class="panel-title">{t('files.title')}</h2>
      <div class="files-toolbar">
        <div class="files-path">
          <button class="btn-ghost sm" onClick={() => setCwd('')} disabled={!cwd}>{t('files.root')}</button>
          {crumbs.map((c, i) => (
            <span key={i} class="files-crumb">
              <span class="dim">/</span>
              <button
                class="btn-ghost sm"
                aria-current={i === crumbs.length - 1 ? 'location' : undefined}
                onClick={() => setCwd(crumbs.slice(0, i + 1).join('/'))}
              >{c}</button>
            </span>
          ))}
        </div>
        <div style="display:flex; gap:10px; align-items:center; flex-direction:row-reverse;">
          {meta && (
            <span class="dim" style="color: var(--text-3); font-size:0.72rem">
              {t('files.filesSize', { n: meta.fileCount, size: fmtBytes(meta.totalBytes) })}
              {meta.truncated && <span title={t('files.listCappedTitle')}> · {t('files.listCapped')}</span>}
            </span>
          )}
          <input
            ref={fileRef}
            type="file"
            multiple
            style="display:none"
            onChange={(e: any) => doUpload(Array.from(e.target.files || []))}
          />
          {!readOnly && (
            <>
              <button class="btn-ghost sm" onClick={newFile} aria-expanded={showNewFile}>{t('files.newFile')}</button>
              <button class="btn-primary sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                {uploading ? t('files.uploading') : cwd ? t('files.uploadTo', { dir: cwd }) : t('files.upload')}
              </button>
            </>
          )}
        </div>
      </div>
      {showNewFile && (
        <div class="files-newfile-row">
          <input
            class="modern-input compact"
            ref={newFileInputRef}
            placeholder={t('files.newFilePath')}
            aria-label={t('files.newFilePathAria')}
            value={newFileName}
            onInput={(e: any) => setNewFileName(e.target.value)}
            onKeyDown={(e: any) => {
              if (e.key === 'Enter') submitNewFile();
              else if (e.key === 'Escape') { setShowNewFile(false); setNewFileName(''); }
            }}
          />
          <button class="btn-primary sm" onClick={submitNewFile} disabled={!newFileName.trim()}>{t('files.create')}</button>
          <button class="btn-ghost sm" onClick={() => { setShowNewFile(false); setNewFileName(''); }}>{t('common.cancel')}</button>
        </div>
      )}
      {uploadMsg && (
        <div
          class="terminal-line"
          style="margin: 8px 0"
          role={uploadMsg.startsWith('Upload failed') ? 'alert' : 'status'}
        >{uploadMsg}</div>
      )}
      {error && <div class="login-error" role="alert" style="margin: 8px 0">{error}</div>}

      <div class="sr-only" role="status" aria-live="polite">{listMsg}</div>

      {/* List semantics: role="list" only while rows exist, so the loading /
          empty status blocks are NEVER list children (only .file-row elements
          are listitems) and an empty workspace never ships a childless list. */}
      <div
        class="file-list"
        role={entries.length > 0 ? 'list' : undefined}
        aria-busy={loading}
        ref={fileListRef}
        tabIndex={-1}
      >
        {loading && entries.length === 0 && (
          <div class="panel-muted" role="status">{t('files.loadingFiles')}</div>
        )}
        {entries.length === 0 && !loading && (
          <div class="empty-state" role="status" style="padding: 32px">{cwd ? t('files.emptyDir') : t('files.emptyWorkspace')}</div>
        )}
        {entries.map((e) => {
          const { Icon: EIcon, color: eColor } = fileTypeMeta(e.path, e.type);
          const glyph = (
            <span class={`file-icon ${e.type}`} style={`color:${eColor};display:inline-flex;align-items:center;justify-content:center`}>
              <EIcon width={15} height={15} />
            </span>
          );
          const label = <span class="mono">{e.path}</span>;
          // Narrow on `type` before acting: a link is neither a file to open nor
          // a folder to descend, and the switch ends on `never` so a new kind of
          // entry is a build error instead of a silent fall-through.
          const nameCell = (() => {
            switch (e.type) {
              case 'link':
                // Not a button on purpose: opening or descending a link is
                // refused server-side, so a clickable name would only ever
                // produce an error toast. The lucide glyph is aria-hidden, so
                // the type + reason are spelled out as text for screen readers
                // (invisible to sighted users) — the icon alone conveys nothing.
                return (
                  <span class="file-name">
                    {glyph}
                    {label}
                    <span class="sr-only">{t('files.linkRow')}</span>
                  </span>
                );
              case 'dir':
                return (
                  <button class="file-name" data-file-row={e.path} onClick={() => setCwd(cwd ? `${cwd}/${e.path}` : e.path)}>
                    {glyph}
                    {label}
                  </button>
                );
              case 'file':
                return (
                  <button class="file-name" data-file-row={e.path} onClick={() => openFile(e.path)}>
                    {glyph}
                    {label}
                  </button>
                );
              default:
                return assertNeverFileEntry(e);
            }
          })();
          return (
            <div class="file-row" role="listitem" key={e.path}>
              {nameCell}
              <span
                class="file-size"
                title={e.type === 'link' ? t('files.linkSizeNote') : undefined}
              >
                {e.type === 'file' ? (
                  fmtBytes(e.size)
                ) : e.type === 'link' ? (
                  // The bytes are the link's own (the target STRING length), so
                  // they are labelled as such — never as content size.
                  <>
                    {fmtBytes(e.size)}
                    <span class="sr-only"> {t('files.linkSizeNote')}</span>
                  </>
                ) : (
                  ''
                )}
              </span>
              <div class="file-actions">
                {e.type === 'file' && (
                  <>
                    <button class="btn-ghost sm" aria-label={t('files.viewAria', { name: e.path })} onClick={() => openFile(e.path)}>{t('files.view')}</button>
                    <button class="btn-ghost sm" onClick={() => downloadFile(e.path)} title={t('files.downloadFile')} aria-label={t('files.downloadAria', { name: e.path })}>
                      <Download width={12} height={12} class="icon" />
                    </button>
                  </>
                )}
                {e.type !== 'link' && (renaming === e.path ? (
                  <input
                    class="modern-input compact"
                    ref={renameInputRef}
                    aria-label={t('files.renameAria', { name: e.path })}
                    value={renameValue}
                    onInput={(ev: any) => setRenameValue(ev.target.value)}
                    onKeyDown={(ev: any) => {
                      if (ev.key === 'Enter') doRename(e.path);
                      else if (ev.key === 'Escape') { setRenaming(null); setRenameValue(''); }
                    }}
                  />
                ) : (
                  !readOnly && (
                    <button class="btn-ghost sm" aria-label={t('files.renameBtnAria', { name: e.path })} onClick={() => startRename(e.path)}>{t('files.rename')}</button>
                  )
                ))}
                {!readOnly && (
                  // A link row has no focusable name, so its Delete button is the
                  // row's focus-restore anchor (see the [entries] effect). The
                  // aria-label names the target: a link row's ONLY control must
                  // say which entry it destroys.
                  <button class="btn-danger sm" aria-label={t('files.deleteBtnAria', { name: e.path })} data-file-row={e.type === 'link' ? e.path : undefined} onClick={() => remove(e.path)}>{t('files.delete')}</button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {preview && (
        <div
          class="modal-overlay"
          onMouseDown={(e: any) => { if (e.target === e.currentTarget) closePreview(); }}
        >
          <div
            class="modal-card file-popup-card"
            role="dialog"
            aria-modal="true"
            aria-label={`Preview ${previewName}`}
            ref={previewCardRef}
          >
            <div class="file-preview-head">
              <h3 class="file-preview-name"><span class="mono">{previewName}</span></h3>
              {editContent !== null && editContent !== preview.content && (
                <span class="dim" style="color: var(--yellow); font-size:0.72rem">{t('files.unsaved')}</span>
              )}
              <span class="dim" style="color: var(--text-3); font-size:0.72rem">
                {preview.binary ? `${fmtBytes(preview.size)} · ${t('files.binary')}` : `${fmtBytes(preview.size)}${preview.truncated ? ` · ${t('files.readOnlyLarge')}` : ''}`}
              </span>
              {!readOnly && editContent !== null && (
                <button class="btn-primary sm" onClick={saveFile} disabled={savingFile}>
                  {savingFile ? t('project.saving') : t('common.save')}
                </button>
              )}
              <button
                class="btn-ghost sm"
                onClick={() => closePreview(() => {
                  window.location.hash = `/project/${slug}?tab=reviews&path=${encodeURIComponent(previewName)}`;
                })}
                disabled={readOnly}
                title={readOnly ? t('files.reviewViewer') : t('files.reviewTitle')}
                aria-label={t('files.reviewAria')}
              >
                <MessageSquare width={12} height={12} class="icon" /> {t('files.review')}
              </button>
              <button class="btn-ghost sm" onClick={() => downloadFile(previewName)} title={t('files.downloadFile')} aria-label={t('files.downloadFile')}>
                <Download width={12} height={12} class="icon" /> {t('files.download')}
              </button>
              <button class="btn-ghost sm" ref={popupCloseRef} onClick={() => closePreview()}>{t('common.close')}</button>
            </div>
            {fileMsg && (
              <div
                class="terminal-line"
                style="margin: 6px 0"
                role={msgRole(fileMsg)}
              >{fileMsg}</div>
            )}
            {preview.binary ? (
              imgUrl ? (
                <div class="file-image-view" style="max-height:60vh;overflow:auto;padding:14px;display:flex;justify-content:center;background:#0a0b0e">
                  <img src={imgUrl} alt={previewName} style="max-width:100%;height:auto;border-radius:6px;object-fit:contain" />
                </div>
              ) : imgLoading ? (
                <div class="empty-state" style="padding: 24px">{t('files.loadingImage')}</div>
              ) : isImagePath(previewName) ? (
                <div class="empty-state" style="padding: 24px">{t('files.imageFail')}</div>
              ) : (
                <div class="empty-state" style="padding: 24px">{t('files.binaryPreview')}</div>
              )
            ) : editContent !== null && !preview.truncated ? (
              <textarea
                class="file-editor mono scrollbar"
                aria-label={t('files.editorAria', { name: previewName })}
                value={editContent}
                readOnly={readOnly}
                onInput={(e: any) => setEditContent(e.target.value)}
                onKeyDown={(e: any) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                    e.preventDefault();
                    saveFile();
                  }
                }}
                spellcheck={false}
              />
            ) : (
              <pre class="file-preview-body mono scrollbar">{preview.content}</pre>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        open={!!confirmDeleteFile}
        danger
        title={t('files.deleteTitle', { path: cwd ? `${cwd}/${confirmDeleteFile?.name}` : (confirmDeleteFile?.name ?? '') })}
        message={confirmDeleteFile?.type === 'link' ? t('files.deleteLinkMessage') : t('files.deleteMessage')}
        confirmLabel={confirmDeleteFile?.type === 'link' ? t('files.deleteConfirmLink') : t('files.deleteConfirm')}
        onConfirm={runRemoveFile}
        onCancel={() => setConfirmDeleteFile(null)}
      />
      <ConfirmModal
        open={pendingDiscard}
        danger
        title={t('files.discardTitle', { path: previewName })}
        message={t('files.discardMessage')}
        confirmLabel={t('files.discardConfirm')}
        onConfirm={confirmDiscard}
        onCancel={cancelDiscard}
      />
    </div>
  );
}

// ── Logs ──────────────────────────────────────────────────────
function LogsPanel({ slug, running }: { slug: string; running?: boolean }) {
  const { t } = useI18n();
  const [logs, setLogs] = useState('');
  const [filter, setFilter] = useState('');
  const [follow, setFollow] = useState(true);
  const [pollFallback, setPollFallback] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let closed = false;
    let timer: number | null = null;
    let socket: WebSocket | null = null;

    const connectWs = () => {
      if (closed) return;
      try {
        socket = new WebSocket(wsUrl(`/ws/projects/${slug}/logs`));
      } catch {
        socket = null;
      }
      if (!socket) {
        startPolling();
        return;
      }
      const fail = () => {
        socket?.close();
        if (!closed) startPolling();
      };
      socket.onerror = fail;
      socket.onopen = () => {
        if (!closed) setLoadedOnce(true);
      };
      socket.onclose = () => {
        if (!closed && !socketWasClosedByUs) startPolling();
      };
      socket.onmessage = (ev) => {
        let msg: any;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'logs' && typeof msg.data === 'string') {
          if (!closed) {
            setLoadedOnce(true);
            setLogs((prev) => (prev + msg.data).slice(-200000));
          }
        }
      };
    };

    let socketWasClosedByUs = false;
    const stopPolling = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startPolling = () => {
      if (timer) return;
      setPollFallback(true);
      const tick = () =>
        getLogs(slug, 500)
          .then((d) => {
            if (!closed) {
              setLoadedOnce(true);
              setLogs(d.logs);
            }
          })
          .catch(() => {});
      tick();
      timer = window.setInterval(tick, 4000);
    };

    connectWs();

    return () => {
      closed = true;
      socketWasClosedByUs = true;
      stopPolling();
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  useEffect(() => {
    const el = bodyRef.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [logs, follow]);

  const filtered = filter.trim()
    ? logs.split('\n').filter((l) => l.toLowerCase().includes(filter.toLowerCase())).join('\n')
    : logs;

  const download = () => {
    const blob = new Blob([logs], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${slug}.log`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(logs);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div class="logs-panel">
      <h2 class="panel-title">{t('logs.title')}</h2>
      <div class="logs-toolbar">
        <input
          class="modern-input"
          style="max-width: 260px"
          placeholder={t('logs.filter')}
          aria-label={t('logs.filterAria')}
          value={filter}
          onInput={(e: any) => setFilter(e.target.value)}
        />
        <button
          class="btn-ghost sm"
          aria-pressed={follow}
          title={t('logs.followTitle')}
          onClick={() => setFollow(!follow)}
        >{follow ? t('logs.autoOn') : t('logs.autoOff')}</button>
        <button class="btn-ghost sm" title={t('logs.copyAllTitle')} onClick={copyAll}>{t('project.copy')}</button>
        <button class="btn-ghost sm" title={t('logs.downloadTitle')} onClick={download}>{t('files.download')}</button>
        <button class="btn-ghost sm" title={t('logs.clearTitle')} onClick={() => setLogs('')}>{t('logs.clear')}</button>
        {pollFallback && (
          <span class="logs-fallback" role="status">{t('logs.fallback')}</span>
        )}
      </div>
      <div class="logs-box mono scrollbar" ref={bodyRef} role="log" aria-live="polite" aria-relevant="additions" aria-busy={!loadedOnce}>
        {filtered
          || (!logs && !loadedOnce && <span class="logs-empty">{t('logs.loading')}</span>)
          || (!logs && running && <span class="logs-empty">{t('logs.noOutput')}</span>)
          || (!logs && <span class="logs-empty">{t('logs.stoppedHint')}</span>)
          || (filter.trim() && <span class="logs-empty">{t('logs.noMatch', { q: filter.trim() })}</span>)}
      </div>
    </div>
  );
}

// ── Scripts ───────────────────────────────────────────────────
function ScriptsPanel({ slug, readOnly }: { slug: string; readOnly?: boolean }) {
  const { t } = useI18n();
  const [scripts, setScripts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState<string | null>(null);
  const [output, setOutput] = useState<{ script: string; exitCode: number | null; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getProjectScripts(slug)
      .then(({ scripts: s }) => setScripts(s))
      .catch((err: any) => setError(err.message))
      .finally(() => setLoading(false));
  }, [slug]);

  const run = async (name: string) => {
    if (readOnly || running !== null) return;
    setRunning(name);
    setError(null);
    setOutput(null);
    try {
      const r = await runProjectScript(slug, name);
      setOutput({ script: name, exitCode: r.exitCode, text: r.output });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setRunning(null);
    }
  };

  const names = Object.keys(scripts);
  return (
    <div class="scripts-panel">
      <h2 class="panel-title">{t('scripts.title')}</h2>
      {error && <div class="login-error" style="margin: 8px 0" role="alert">{error}</div>}
      {loading ? (
        <p role="status">{t('scripts.loading')}</p>
      ) : names.length === 0 ? (
        <div class="empty-state" style="padding: 32px">
          {t('scripts.none')} <span class="dim">{t('scripts.noneHint')}</span>
        </div>
      ) : (
        <div class="scripts-grid">
          {names.map((n) => (
            <button class="script-card" key={n} onClick={() => run(n)} disabled={running !== null || readOnly} title={readOnly ? t('project.viewerNoStart') : undefined} aria-label={t('scripts.runAria', { name: n })}>
              <span class="script-name mono">{n}</span>
              <span class="script-cmd">{scripts[n]}</span>
              {running === n && <span class="dim">{t('scripts.running')}</span>}
            </button>
          ))}
        </div>
      )}
      {output && (
        <div class="file-preview" style="margin-top: 16px">
          <div class="file-preview-head">
            <span class="mono">npm run {output.script}</span>
            <span style={`color: ${output.exitCode === 0 ? 'var(--green)' : 'var(--red)'}`} role="status">
              exit {output.exitCode === null ? '…' : output.exitCode}
            </span>
          </div>
          <pre class="file-preview-body mono scrollbar" role="status">{output.text || t('scripts.noOutput')}</pre>
        </div>
      )}
    </div>
  );
}
