import { useState, useEffect, useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import {
  Loader2,
  Lock,
  LockOpen,
  KeyRound,
  Download,
  Upload,
  ShieldCheck,
  Settings as SettingsIcon,
  BellRing,
  Plus,
  Trash2,
  HardDrive,
  RefreshCw,
  DownloadCloud,
  CheckCircle2,
  TriangleAlert,
  ScrollText,
  Gauge,
  Info,
  Container,
} from 'lucide-preact';
import { useAuth } from '../auth';
import {
  getProvidersLockStatus,
  setProvidersPassword,
  removeProvidersPassword,
  exportSettings,
  importSettings,
  clearProvidersUnlock,
  setProvidersUnlock,
  relockProviders,
  getAuditLog,
  listWebhooks,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  testWebhook,
  getStorageMetrics,
  getServerInfo,
  getUpdates,
  checkUpdates,
  getUpdatesLog,
  applyUpdates,
  getDashboardPortChange,
  getDashboardPortManagerInfo,
  startDashboardPortChange,
  WEBHOOK_EVENTS,
  type BackupFile,
  type Webhook,
  type WebhookEvent,
  type WebhookInput,
  type StorageMetrics,
  type ServerInfo,
  type ApplyState,
  type ComponentStatus,
  type UpdatesStatus,
  type UpdatesLog,
  type DashboardPortManagerInfo,
  type DashboardPortOperation,
} from '../api';
import { PwMeter } from '../components/PwMeter';
import { ReAuthModal } from '../components/ReAuthModal';
import { ConfirmModal } from '../components/ConfirmModal';
import { WorkspaceImagePanel } from '../components/WorkspaceImagePanel';
import { fmtBytes } from '../lib/size';
import { readPerfMetrics, clearPerfMetrics, median, type PerfStore, type FramePerf, type ShellPerf } from '../lib/perf-metrics';
import { type Msg, AuditLog, UPDATE_RUNNING_STATES } from './settings-shared';
import { useI18n } from '../i18n';

const APP_VERSION = 'BETA';

type SensitiveAction = 'save-lock' | 'disable-lock' | 'export' | 'import' | 'apply-update';

type UpdateTarget = { component: 'opencode' | 'code-server' | 'all'; label: string; toVersion: string };

function useApplyLabels(): Record<ApplyState, string> {
  const { t2 } = useI18n();
  return {
    idle: t2('خامل', 'Idle'),
    downloading: t2('جارٍ التنزيل', 'Downloading'),
    verifying: t2('جارٍ التحقق', 'Verifying'),
    installing: t2('جارٍ التثبيت', 'Installing'),
    restarting: t2('جارٍ إعادة التشغيل', 'Restarting'),
    'verifying-boot': t2('التحقق من الإقلاع', 'Verifying boot'),
    ok: t2('تم التحديث', 'Updated'),
    failed: t2('فشل', 'Failed'),
    rollback: t2('جارٍ التراجع', 'Rolling back'),
  };
}

function ApplyProgress({ state }: { state: ApplyState }) {
  const labels = useApplyLabels();
  const idx = UPDATE_RUNNING_STATES.indexOf(state);
  if (idx === -1) return null;
  return (
    <div class="upd-track" role="status">
      <div class="upd-steps">
        {UPDATE_RUNNING_STATES.map((s, i) => (
          <span key={s} class={`upd-step${i < idx ? ' done' : i === idx ? ' current' : ''}`} title={labels[s]} />
        ))}
      </div>
      <span class="dim" style="font-size:0.68rem; white-space:nowrap">{labels[state]}…</span>
    </div>
  );
}

interface WhRowProps {
  w: Webhook;
  onChanged: (msg: string) => void;
  onDelete: () => void;
}

/** One webhook editor row — self-contained local state, merged on Save. */
function WhRow({ w, onChanged, onDelete }: WhRowProps) {
  const { t, t2 } = useI18n();
  const [name, setName] = useState(w.name);
  const [url, setUrl] = useState(w.url);
  const [events, setEvents] = useState<WebhookEvent[]>([...w.events]);
  const [enabled, setEnabled] = useState(w.enabled);
  const [secret, setSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const toggleEvent = (ev: WebhookEvent) => () =>
    setEvents((cur) => (cur.includes(ev) ? cur.filter((x) => x !== ev) : [...cur, ev]));

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const body: WebhookInput = { name, url, events, enabled };
      if (secret.trim()) body.secret = secret.trim();
      else if (clearSecret) body.secret = '';
      await updateWebhook(w.id, body);
      setSecret('');
      setClearSecret(false);
      onChanged(t2(`حُفظ الويب هوك '${name.trim()}'.`, `Webhook '${name.trim()}' saved.`));
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message || t2('فشل حفظ الويب هوك', 'Failed to save webhook') });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await testWebhook({ id: w.id });
      setMsg(
        r.ok
          ? { type: 'ok', text: t2(`تم التسليم — استجاب المستقبِل بـ HTTP ${r.status}.`, `Test delivered — receiver answered HTTP ${r.status}.`) }
          : { type: 'err', text: r.error || t2('فشل تسليم الاختبار', 'Test delivery failed') }
      );
    } catch (err: any) {
      setMsg({ type: 'err', text: err.message || t2('فشل تسليم الاختبار', 'Test delivery failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="wh-card">
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <input class="modern-input" style="max-width:190px" placeholder={t2('الاسم', 'Name')} value={name} onInput={(e: any) => setName(e.currentTarget.value)} />
        <input class="modern-input" style="flex:1; min-width:260px" placeholder="https://…" value={url} onInput={(e: any) => setUrl(e.currentTarget.value)} />
        <label class="wh-event-label" style="white-space:nowrap">
          <input type="checkbox" checked={enabled} onChange={(e: any) => setEnabled(e.currentTarget.checked)} /> {t2('مفعّل', 'enabled')}
        </label>
        <button class="btn-ghost sm" onClick={test} disabled={busy}>{t2('اختبار', 'Test')}</button>
        <button class="btn-primary sm" onClick={save} disabled={busy}>{busy ? t2('جارٍ الحفظ…', 'Saving…') : t('common.save')}</button>
        <button class="btn-ghost sm danger-icon" onClick={onDelete} title={t2('حذف الويب هوك', 'Delete webhook')} aria-label={t2('حذف الويب هوك', 'Delete webhook')}>
          <Trash2 width={13} height={13} class="icon" />
        </button>
      </div>
      <div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
        {WEBHOOK_EVENTS.map((ev) => (
          <label class="wh-event-label" key={ev}>
            <input type="checkbox" checked={events.includes(ev)} onChange={toggleEvent(ev)} /> {ev}
          </label>
        ))}
        {w.hasSecret && <span class="meta-chip" style="color:var(--text-3)">{t2('سر HMAC مضبوط', 'HMAC secret set')}</span>}
      </div>
      <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <input
          class="modern-input"
          type="password"
          style="max-width:300px"
          placeholder={w.hasSecret ? t2('سر توقيع جديد (اتركه فارغاً للإبقاء على الحالي)', 'New signing secret (blank = keep current)') : t2('سر توقيع اختياري', 'Optional signing secret')}
          value={secret}
          onInput={(e: any) => setSecret(e.currentTarget.value)}
        />
        {(w.hasSecret || secret.trim()) && (
          <label class="wh-event-label" style="white-space:nowrap">
            <input type="checkbox" checked={clearSecret} onChange={(e: any) => setClearSecret(e.currentTarget.checked)} /> {t2('إزالة السر', 'remove secret')}
          </label>
        )}
      </div>
      {msg && <div class={msg.type === 'ok' ? 'chat-save-msg' : 'login-error'} style="margin-top:6px" role={msg.type === 'ok' ? 'status' : 'alert'}>{msg.text}</div>}
    </div>
  );
}

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms >= 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

/** DCL of 0 means 'not stamped' (SW-cached shell) — render it as such. */
function fmtDcl(ms: number): string {
  return fmtMs(ms || null);
}

function fmtAgo(at: number): string {
  const s = Math.max(1, Math.round((Date.now() - at) / 1000));
  if (s < 60) return t2Compat(`${s} ثانية مضت`, `${s}s ago`);
  const m = Math.round(s / 60);
  if (m < 60) return t2Compat(`${m} دقيقة مضت`, `${m}m ago`);
  const h = Math.round(m / 60);
  if (h < 24) return t2Compat(`${h} ساعة مضت`, `${h}h ago`);
  return t2Compat(`${Math.round(h / 24)} يوم مضى`, `${Math.round(h / 24)}d ago`);
}

// Module-level fallback so fmtAgo works outside the component tree too — the
// panel passes its own t2 through props, this is only a safety net.
let t2Compat: (ar: string, en: string) => string = (_ar, en) => en;

function FrameTable({
  title,
  rows,
  t2,
}: {
  title: string;
  rows: FramePerf[];
  t2: (ar: string, en: string) => string;
}) {
  const latest = rows[rows.length - 1];
  const okRows = rows.filter((r) => !r.errored);
  const med = median(okRows.map((r) => r.totalMs));
  return (
    <div style="margin-bottom:14px">
      <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">
        <strong style="font-size:0.82rem">{title}</strong>
        <span style="font-size:0.68rem;color:var(--text-3)">
          {t2('الوسيط', 'median')} <code class="mono">{fmtMs(med)}</code>
        </span>
      </div>
      {!latest ? (
        <div class="settings-hint">{t2('لا قياسات بعد — افتح الصفحة مرة واحدة على الأقل.', 'No measurements yet — open the page at least once.')}</div>
      ) : (
        <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:6px">
          <span style="font-size:0.7rem;color:var(--text-2)">
            {t2('آخر تحميل', 'Last load')}
            {' '}<code class="mono" style="font-weight:600">{fmtMs(latest.totalMs)}</code>
            {' '}· {t2('استقصاء الحالة', 'status probe')} <code class="mono">{fmtMs(latest.probeMs)}</code>
            {' '}· {t2('الإطار', 'frame')} <code class="mono">{fmtMs(latest.frameMs)}</code>
            {latest.errored && <span style="color:var(--red)"> · {t2('فشل', 'failed')}</span>}
          </span>
          <span style="font-size:0.68rem;color:var(--text-3)">{fmtAgo(latest.at)}</span>
        </div>
      )}
      {okRows.length > 1 && (
        <div style="display:flex;gap:2px;margin-top:8px;align-items:flex-end;height:26px" aria-hidden="true">
          {okRows.slice(-12).map((r, i) => {
            const max = Math.max(...okRows.slice(-12).map((x) => x.totalMs), 1);
            const h = Math.max(3, Math.round((r.totalMs / max) * 26));
            return (
              <div
                key={i}
                style={`width:10px;height:${h}px;background:var(--accent,#4f8cff);opacity:0.75;border-radius:2px 2px 0 0`}
                title={`${fmtMs(r.totalMs)} · ${fmtAgo(r.at)}`}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function ShellRow({ shell, t2 }: { shell: ShellPerf | undefined; t2: (ar: string, en: string) => string }) {
  return (
    <div style="margin-bottom:14px">
      <strong style="font-size:0.82rem">{t2('غلاف التطبيق (هذا التحميل)', 'App shell (this load)')}</strong>
      {!shell ? (
        <div class="settings-hint">{t2('لم تُسجَّل قياسات بعد.', 'No measurements recorded yet.')}</div>
      ) : (
        <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:6px">
          <span style="font-size:0.7rem;color:var(--text-2)">
            {shell.fromCache ? (
              <span style="color:var(--green,#3ecf8e)">{t2('من الذاكرة (SW)', 'from cache (SW)')}</span>
            ) : (
              <span>{t2('من الشبكة', 'from network')}</span>
            )}
            {' '}· {t2('جلب الغلاف', 'shell fetch')} <code class="mono">{fmtMs(shell.shellTransferMs)}</code>
            {shell.fcpMs !== null && <> · FCP <code class="mono">{fmtMs(shell.fcpMs)}</code></>}
            {' '}· DCL <code class="mono">{fmtDcl(shell.domContentLoadedMs)}</code>
            {shell.loadMs !== null && <> · {t2('تحميل كامل', 'full load')} <code class="mono">{fmtMs(shell.loadMs)}</code></>}
          </span>
        </div>
      )}
    </div>
  );
}

function PerfPanel() {
  const { t, t2 } = useI18n();
  t2Compat = t2; // keep the fmtAgo fallback in sync with the active language
  const [perf, setPerf] = useState<PerfStore | null>(null);
  useEffect(() => {
    setPerf(readPerfMetrics());
  }, []);
  const shell = perf?.shell[perf.shell.length - 1];
  return (
    <section class="panel settings-section" id="sec-perf">
      <SectionHead
        icon={<Gauge width={15} height={15} />}
        title={t2('قياسات الأداء', 'Performance measurements')}
        desc={t2(
          'توقيتات حقيقية من هذا المتصفح: أزمنة التنقل للغلاف، وزمن انتظار تحميل إطاري VS Code و opencode (من الاستقصاء حتى جاهزية الإطار). تُخزَّن محليًا فقط ولا تُرسل لأي مكان.',
          'Real timings from this browser: Navigation Timing for the shell, and the wait for the VS Code / opencode frames to load (status probe → frame ready). Stored locally only — never sent anywhere.',
        )}
        action={
          <button
            class="btn-ghost sm"
            onClick={() => {
              clearPerfMetrics();
              setPerf(readPerfMetrics());
            }}
          >
            <Trash2 width={13} height={13} class="icon" /> {t('common.delete')}
          </button>
        }
      />
      <div style="margin-top:12px">
        <ShellRow shell={shell} t2={t2} />
        <FrameTable title="VS Code" rows={perf?.ide ?? []} t2={t2} />
        <FrameTable title="opencode" rows={perf?.opencode ?? []} t2={t2} />
      </div>
    </section>
  );
}

/** Icon tile + title + description — the shared header of every settings section. */
function SectionHead({
  icon,
  title,
  desc,
  action,
}: {
  icon: ComponentChildren;
  title: string;
  desc?: ComponentChildren;
  action?: ComponentChildren;
}) {
  return (
    <div class="set-head">
      <span class="set-head-icon" aria-hidden="true">{icon}</span>
      <div class="set-head-text">
        <h2 class="set-title">{title}</h2>
        {desc && <div class="set-desc">{desc}</div>}
      </div>
      {action && <div class="set-head-action">{action}</div>}
    </div>
  );
}

interface NavItem {
  id: string;
  icon: ComponentChildren;
  label: string;
}

/** Sticky in-page section nav — the admin page is long; this keeps it reachable. */
function SettingsNav({ items, active, onGo }: { items: NavItem[]; active: string; onGo: (id: string) => void }) {
  const { t2 } = useI18n();
  return (
    <nav class="set-subnav" aria-label={t2('أقسام الإعدادات', 'Settings sections')}>
      {items.map((s) => (
        <button
          key={s.id}
          class={active === s.id ? 'active' : ''}
          aria-current={active === s.id ? 'true' : undefined}
          onClick={() => onGo(s.id)}
        >
          <span class="icon-wrap" aria-hidden="true">{s.icon}</span>
          {s.label}
        </button>
      ))}
    </nav>
  );
}

export function Settings() {
  const { user } = useAuth();
  const { t, t2, lang } = useI18n();

  // ── Route guard: admin-only ──
  // Redirect inside an effect (never during render); the null return sits after
  // every hook so hook order stays stable across the user null→role transition.
  const isAdmin = !user || user.role === 'admin';
  const confirmedAdmin = user?.role === 'admin';
  useEffect(() => {
    if (user && user.role !== 'admin') window.location.hash = '/profile';
  }, [user]);

  // ── Sticky section nav: which section is currently in view ──
  const SETTINGS: NavItem[] = [
    { id: 'sec-security', icon: <KeyRound width={13} height={13} class="icon" />, label: t2('الأمان', 'Security') },
    { id: 'sec-webhooks', icon: <BellRing width={13} height={13} class="icon" />, label: t2('التنبيهات', 'Alerts') },
    { id: 'sec-network', icon: <SettingsIcon width={13} height={13} class="icon" />, label: t2('منفذ اللوحة', 'Dashboard port') },
    { id: 'sec-storage', icon: <HardDrive width={13} height={13} class="icon" />, label: t2('التخزين', 'Storage') },
    { id: 'sec-backup', icon: <DownloadCloud width={13} height={13} class="icon" />, label: t2('النسخ الاحتياطي', 'Backup') },
    { id: 'sec-activity', icon: <ScrollText width={13} height={13} class="icon" />, label: t2('النشاط', 'Activity') },
    { id: 'sec-updates', icon: <RefreshCw width={13} height={13} class="icon" />, label: t2('التحديثات', 'Updates') },
    ...(confirmedAdmin ? [{ id: 'sec-workspace-image', icon: <Container width={13} height={13} class="icon" />, label: t('workspaceImage.nav') }] : []),
    { id: 'sec-perf', icon: <Gauge width={13} height={13} class="icon" />, label: t2('الأداء', 'Performance') },
    { id: 'sec-about', icon: <Info width={13} height={13} class="icon" />, label: t2('حول', 'About') },
  ];

  const [activeSec, setActiveSec] = useState('sec-security');
  useEffect(() => {
    if (!isAdmin) return;
    const main = document.querySelector('.main');
    const els = SETTINGS.map((s) => document.getElementById(s.id)).filter((el): el is HTMLElement => !!el);
    if (!els.length || !main) return;
    const visible = new Set<string>();
    // Probe design (both breakpoints): sections land at 72px via scroll-margin
    // INSIDE .main, so the observer roots at .main. rootMargin's TOP sign is
    // load-bearing: NEGATIVE shrinks the root (band starts at +70 = just above
    // the 72px landing line, below the ≈46px sticky bar); a positive value
    // would EXPAND it to -70 and decouple the event boundary from the area
    // band below — entries then never change at rest and the last-reported
    // section stayed highlighted. The band must stay identical to the area
    // constants (70 … clientHeight*0.45) or selection goes stale.
    // Selection is by LARGEST share inside the band: "first still
    // intersecting" kept the highlight on a tall predecessor's tail while the
    // next section filled the whole screen.
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.add(e.target.id);
          else visible.delete(e.target.id);
        }
        // At the very bottom the LAST section can never reach the probe line
        // (the pane clamps before it gets there), so without this branch the
        // highlight froze on the previous section after clicking it.
        const atBottom =
          main.scrollHeight - main.scrollTop - main.clientHeight < 40;
        let pick: NavItem | null = null;
        if (atBottom) {
          pick = SETTINGS[SETTINGS.length - 1];
        } else {
          const rootTop = main.getBoundingClientRect().top;
          const bandTop = 70;
          const bandBottom = main.clientHeight * 0.45;
          let bestArea = 0;
          for (const s of SETTINGS) {
            if (!visible.has(s.id)) continue;
            const el = document.getElementById(s.id);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const top = r.top - rootTop;
            const area = Math.min(bandBottom, top + r.height) - Math.max(bandTop, top);
            if (area > bestArea) {
              bestArea = area;
              pick = s;
            }
          }
        }
        if (pick) setActiveSec(pick.id);
      },
      { root: main, rootMargin: '-70px 0px -55% 0px' }
    );
    els.forEach((el) => io.observe(el));
    // The observer alone can miss the bottom: once the pane clamps, no
    // intersection CHANGES again, so its atBottom branch may never re-run.
    // A passive scroll listener closes that gap (same-value setState bails).
    const onScroll = () => {
      if (main.scrollHeight - main.scrollTop - main.clientHeight < 40) {
        setActiveSec(SETTINGS[SETTINGS.length - 1].id);
      }
    };
    main.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      io.disconnect();
      main.removeEventListener('scroll', onScroll);
    };
  }, [isAdmin, confirmedAdmin]);

  const gotoSection = (id: string) => {
    setActiveSec(id);
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  // ── Providers security lock ──
  const [lockEnabled, setLockEnabled] = useState<boolean | null>(null);
  const [lockFetchError, setLockFetchError] = useState(false);
  const [lockNewPw, setLockNewPw] = useState('');
  const [lockConfirmPw, setLockConfirmPw] = useState('');
  const [lockMsg, setLockMsg] = useState<Msg>(null);
  const pendingLockPw = useRef('');

  // ── Backup ──
  const [backupMsg, setBackupMsg] = useState<Msg>(null);
  const [importName, setImportName] = useState('');
  const pendingImportRef = useRef<BackupFile | null>(null);

  // ── Notifications / Webhooks ──
  const [webhooks, setWebhooks] = useState<Webhook[] | null>(null);
  const [whMsg, setWhMsg] = useState<Msg>(null);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whDelete, setWhDelete] = useState<Webhook | null>(null);
  const [whDeleting, setWhDeleting] = useState(false);

  // ── Dashboard host-port guide ──
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [dashboardPortDraft, setDashboardPortDraft] = useState('');
  const [portInfoError, setPortInfoError] = useState<string | null>(null);
  const [portManagerInfo, setPortManagerInfo] = useState<DashboardPortManagerInfo | null>(null);
  const [portManagerAvailable, setPortManagerAvailable] = useState<boolean | null>(null);
  const [portOperation, setPortOperation] = useState<DashboardPortOperation | null>(null);
  const [portOperationBusy, setPortOperationBusy] = useState(false);
  const [portChangeConfirm, setPortChangeConfirm] = useState(false);
  const [portChangeError, setPortChangeError] = useState<string | null>(null);
  const [portStatusDisconnected, setPortStatusDisconnected] = useState(false);

  // ── Disk usage / storage metrics ──
  const [storage, setStorage] = useState<StorageMetrics | null>(null);
  const [storageRefreshing, setStorageRefreshing] = useState(false);
  const [storageMsg, setStorageMsg] = useState<Msg>(null);
  const [storageAnnounce, setStorageAnnounce] = useState('');

  // An aria-live region only announces content that CHANGED, so two identical
  // consecutive outcomes set the same string and Preact bails out with zero
  // DOM mutations → nothing is announced. Clear first, then set the text on
  // the next macrotask: two renders, two announcements. setTimeout, not
  // queueMicrotask (Preact batches those into one render) and not rAF (it
  // never fires in a background tab). Mirrors DigestPanel's announce().
  const storageAnnounceTimerRef = useRef<number | null>(null);
  const announceStorage = (text: string) => {
    if (storageAnnounceTimerRef.current !== null) window.clearTimeout(storageAnnounceTimerRef.current);
    setStorageAnnounce('');
    storageAnnounceTimerRef.current = window.setTimeout(() => {
      storageAnnounceTimerRef.current = null;
      setStorageAnnounce(text);
    }, 60);
  };
  useEffect(() => () => {
    if (storageAnnounceTimerRef.current !== null) window.clearTimeout(storageAnnounceTimerRef.current);
  }, []);

  useEffect(() => {
    listWebhooks()
      .then((r) => setWebhooks(r.webhooks))
      .catch((err: any) => {
        setWhMsg({ type: 'err', text: err.message || t2('فشل تحميل الويب هوكات', 'Failed to load webhooks') });
        setWebhooks([]);
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    getServerInfo()
      .then((r) => {
        if (cancelled) return;
        setServerInfo(r);
        setDashboardPortDraft(String(r.dashboardHostPort));
      })
      .catch((err: any) => {
        if (!cancelled) setPortInfoError(err.message || t2('تعذّر تحميل إعداد المنفذ الحالي.', 'Could not load the current port configuration.'));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!confirmedAdmin) return;
    let cancelled = false;
    getDashboardPortManagerInfo()
      .then((info) => {
        if (cancelled) return;
        setPortManagerAvailable(true);
        setPortManagerInfo(info);
        if (info.latestOperation && info.latestOperation.status !== 'succeeded') {
          setPortOperation(info.latestOperation);
        }
      })
      .catch(() => {
        if (!cancelled) setPortManagerAvailable(false);
      });
    return () => { cancelled = true; };
  }, [confirmedAdmin]);

  useEffect(() => {
    const operationId = portOperation?.id;
    if (!operationId) return;
    let cancelled = false;
    let timer: number | null = null;
    const poll = async () => {
      try {
        const operation = await getDashboardPortChange(operationId);
        if (cancelled) return;
        setPortOperation(operation);
        setPortStatusDisconnected(false);
        if (operation.status === 'succeeded') {
          if (portManagerInfo?.tls) {
            setServerInfo((current) => current ? { ...current, dashboardHostPort: operation.targetPort } : current);
            setDashboardPortDraft(String(operation.targetPort));
          } else {
            timer = window.setTimeout(() => {
              const next = new URL(window.location.href);
              next.port = String(operation.targetPort);
              window.location.replace(next.href);
            }, 1200);
          }
          return;
        }
        if (operation.status === 'failed') return;
      } catch {
        if (cancelled) return;
        setPortStatusDisconnected(true);
      }
      timer = window.setTimeout(poll, 1500);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [portOperation?.id, portManagerInfo?.tls]);

  useEffect(() => {
    let cancelled = false;
    getStorageMetrics()
      .then((r) => { if (!cancelled) setStorage(r); })
      .catch((err: any) => {
        if (cancelled) return;
        const text = err.message || t2('فشل تحميل إحصاءات التخزين', 'Failed to load storage metrics');
        setStorageMsg({ type: 'err', text });
        announceStorage(text);
      });
    return () => { cancelled = true; };
  }, []);

  const refreshStorage = async () => {
    if (storageRefreshing) return;
    setStorageRefreshing(true);
    setStorageMsg(null);
    try {
      const r = await getStorageMetrics(true);
      setStorage(r);
      const text = t2('تم تحديث إحصاءات التخزين', 'Storage refreshed');
      setStorageMsg({ type: 'ok', text });
      announceStorage(text);
    } catch (err: any) {
      const text = err.message || t2('فشل تحديث التخزين', 'Failed to refresh storage');
      setStorageMsg({ type: 'err', text });
      announceStorage(text);
    } finally {
      setStorageRefreshing(false);
    }
  };

  // ── Updates (opencode + code-server) ──
  const [updates, setUpdates] = useState<UpdatesStatus | null>(null);
  const [updatesMsg, setUpdatesMsg] = useState<Msg>(null);
  const [updatesChecking, setUpdatesChecking] = useState(false);
  const [updatesCheckError, setUpdatesCheckError] = useState<string | null>(null);
  const [updateConfirm, setUpdateConfirm] = useState<UpdateTarget | null>(null);
  const [applyInFlight, setApplyInFlight] = useState(false);
  const [updLogOpen, setUpdLogOpen] = useState(false);
  const [updLog, setUpdLog] = useState<UpdatesLog | null>(null);
  const [updLogLoading, setUpdLogLoading] = useState(false);
  const [updLogError, setUpdLogError] = useState<string | null>(null);
  const pendingUpdateComponent = useRef<'opencode' | 'code-server' | 'all'>('opencode');
  const updatesPanelRef = useRef<HTMLElement | null>(null);
  const updLogAlive = useRef(true);
  const lastUpdLogFetch = useRef(0);
  useEffect(() => () => { updLogAlive.current = false; }, []);

  useEffect(() => {
    let cancelled = false;
    getUpdates()
      .then((r) => {
        if (cancelled) return;
        setUpdatesCheckError(null);
        setUpdates(r);
        // Reached this page mid-apply (reload, or a fresh tab during a run):
        // resume progress polling instead of freezing on one stale step.
        if (r.components.some((c) => c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState))) {
          setApplyInFlight(true);
        }
      })
      .catch((err: any) => {
        if (cancelled) return;
        setUpdatesCheckError(err.message || t2('فشل تحميل حالة التحديثات', 'Failed to load update status'));
      });
    return () => { cancelled = true; };
  }, []);

  const retryLoadUpdates = async () => {
    setUpdatesCheckError(null);
    try {
      const r = await getUpdates();
      setUpdates(r);
      if (r.components.some((c) => c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState))) {
        setApplyInFlight(true);
      }
    } catch (err: any) {
      setUpdatesCheckError(err.message || t2('فشل تحميل حالة التحديثات', 'Failed to load update status'));
    }
  };

  // Poll while an apply runs in the background (202 → server continues).
  useEffect(() => {
    if (!applyInFlight) return;
    let alive = true;
    const tick = async () => {
      try {
        const r = await getUpdates();
        if (!alive) return;
        setUpdates(r);
        const stillRunning = r.components.some((c) => c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState));
        if (!stillRunning) {
          const failed = r.components.some((c) => c.applyState === 'failed');
          const ok = r.components.some((c) => c.applyState === 'ok');
          if (failed || ok) {
            setApplyInFlight(false);
            // Landing verdict — sidebar clears its 'applying' state at once.
            window.dispatchEvent(new CustomEvent('wsd:updates-changed'));
            setUpdatesMsg(failed
              ? { type: 'err', text: t2('لم يكتمل أحد التحديثات بشكل نظيف — انظر حالة المكوّن أدناه.', 'An update did not finish cleanly — see the component status below.') }
              : { type: 'ok', text: t2('اكتمل التحديث — النسخة الجديدة تعمل الآن.', 'Update finished — the new version is live.') });
          }
        }
      } catch {
        // transient network error — keep polling; the server continues.
      }
    };
    const t = setInterval(tick, 2500);
    tick();
    return () => { alive = false; clearInterval(t); };
  }, [applyInFlight]);

  // Idle re-check: catches an update started in ANOTHER tab (or a server-side
  // scheduled change) — this tab's applyInFlight stays false until a running
  // component appears, then the fast 2.5s poll above takes over.
  useEffect(() => {
    if (applyInFlight) return;
    let alive = true;
    let inflight = false;
    const recheck = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const r = await getUpdates();
        if (!alive) return;
        setUpdates(r);
        if (r.components.some((c) => c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState))) {
          setApplyInFlight(true);
        }
      } catch {
        // transient — next tick retries.
      } finally {
        inflight = false;
      }
    };
    const timer = setInterval(recheck, 30_000);
    const onVisible = () => { if (!document.hidden) recheck(); };
    window.addEventListener('pageshow', recheck);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('pageshow', recheck);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [applyInFlight]);

  const openUpdatesLog = () => {
    const next = !updLogOpen;
    setUpdLogOpen(next);
    if (!next) return;
    if (!updLogAlive.current) return;
    setUpdLogLoading(true);
    setUpdLogError(null);
    getUpdatesLog()
      .then((r) => { if (updLogAlive.current) setUpdLog(r); })
      .catch((err: any) => { if (updLogAlive.current) setUpdLogError(err.message || t2('فشل تحميل سجل التحديثات', 'Failed to load update log')); })
      .finally(() => { if (updLogAlive.current) setUpdLogLoading(false); });
  };

  // Keep the open log viewer in sync: re-fetch whenever the status snapshot
  // changes (2.5s apply poll / 30s idle recheck) so new lines appear without
  // a collapse/expand. Skips the loading flash — that stays on initial open.
  // Throttled to ≥10s between fetches: GET /api/updates/log shares the
  // 'update-check' rate-limit scope (6/min in production), so the 2.5s apply
  // poll must never drain the budget the manual "Check now" button needs.
  useEffect(() => {
    if (!updLogOpen) return;
    let alive = true;
    const now = Date.now();
    if (now - lastUpdLogFetch.current >= 10_000) {
      lastUpdLogFetch.current = now;
      getUpdatesLog()
        .then((r) => { if (alive) setUpdLog(r); })
        .catch((err: any) => { if (alive) setUpdLogError(err.message || t2('فشل تحميل سجل التحديثات', 'Failed to load update log')); });
    }
    return () => { alive = false; };
  }, [updLogOpen, updates]);

  const whRefresh = async (okText?: string) => {
    try {
      const r = await listWebhooks();
      setWebhooks(r.webhooks);
      if (okText) setWhMsg({ type: 'ok', text: okText });
      else setWhMsg(null);
    } catch (err: any) {
      setWhMsg({ type: 'err', text: err.message || t2('فشل تحديث الويب هوكات', 'Failed to refresh webhooks') });
    }
  };

  const whAdd = async () => {
    if (!whName.trim() || !whUrl.trim()) {
      setWhMsg({ type: 'err', text: t2('اسم الويب هوك والرابط مطلوبان.', 'Webhook name and URL are required.') });
      return;
    }
    try {
      await createWebhook({ name: whName.trim(), url: whUrl.trim(), events: ['crash'], enabled: true });
      setWhName('');
      setWhUrl('');
      await whRefresh(t2("أُضيف الويب هوك (مشترك في 'crash'). عدّل الأحداث أدناه عند الحاجة.", "Webhook added (subscribed to 'crash'). Edit events below if needed."));
    } catch (err: any) {
      setWhMsg({ type: 'err', text: err.message || t2('فشل إضافة الويب هوك', 'Failed to add webhook') });
    }
  };

  const whConfirmDelete = async () => {
    if (!whDelete) return;
    setWhDeleting(true);
    try {
      await deleteWebhook(whDelete.id);
      setWhDelete(null);
      await whRefresh(t2(`حُذف الويب هوك '${whDelete.name}'.`, `Webhook '${whDelete.name}' deleted.`));
    } catch (err: any) {
      setWhMsg({ type: 'err', text: err.message || t2('فشل حذف الويب هوك', 'Failed to delete webhook') });
    } finally {
      setWhDeleting(false);
    }
  };

  const dashboardPortNumber = /^\d+$/.test(dashboardPortDraft) ? Number(dashboardPortDraft) : NaN;
  const dashboardPortValid =
    Number.isSafeInteger(dashboardPortNumber) &&
    dashboardPortNumber >= 1024 &&
    dashboardPortNumber <= 65535 &&
    dashboardPortNumber !== serverInfo?.embeddedProxyPort &&
    dashboardPortNumber !== 48765;
  const dashboardPortChanged = dashboardPortValid && dashboardPortNumber !== serverInfo?.dashboardHostPort;
  const dashboardPortUnchanged = dashboardPortValid && !dashboardPortChanged;

  const startPortChange = async () => {
    if (!serverInfo || !dashboardPortChanged || portOperationBusy) return;
    setPortOperationBusy(true);
    setPortChangeError(null);
    try {
      const operation = await startDashboardPortChange(dashboardPortNumber, serverInfo.dashboardHostPort);
      setPortOperation(operation);
      setPortChangeConfirm(false);
    } catch (err: any) {
      const code = err?.code || err?.message;
      setPortChangeError(
        code === 'port_in_use'
          ? t2('المنفذ المطلوب مستخدم بالفعل على المضيف.', 'The requested port is already in use on the host.')
          : code === 'stale_port'
            ? t2('تغيّر المنفذ الحالي. أعد تحميل الإعدادات قبل المحاولة.', 'The current port changed. Reload Settings before trying again.')
            : code === 'operation_in_progress'
              ? t2('هناك تغيير منفذ جارٍ بالفعل.', 'A port change is already in progress.')
              : err?.message || t2('تعذّر بدء تغيير المنفذ.', 'Could not start the port change.'),
      );
    } finally {
      setPortOperationBusy(false);
    }
  };

  const doCheckUpdates = async () => {
    if (updatesChecking || applyInFlight) return;
    setUpdatesChecking(true);
    setUpdatesMsg(null);
    try {
      const r = await checkUpdates();
      setUpdatesCheckError(null);
      setUpdates(r);
    } catch (err: any) {
      setUpdatesMsg({ type: 'err', text: err.message || t2('فشل التحقق من التحديثات', 'Failed to check updates') });
    } finally {
      setUpdatesChecking(false);
    }
  };

  /** Map a registry-unreachable component to its honest status-hint text. */
  const updUnknownHint = (id: 'opencode' | 'code-server'): string =>
    id === 'opencode'
      ? t2('تعذّر الوصول إلى سجل npm — لا يمكن التحقق الآن.', 'npm registry unreachable — cannot check right now.')
      : t2('تعذّر الوصول إلى GitHub — لا يمكن التحقق الآن.', 'GitHub unreachable — cannot check right now.');

  const beginUpdate = (component: 'opencode' | 'code-server' | 'all') => {
    // 'all' must never sweep already-current components: the backend's
    // code-server preflight rejects a not-newer target and marks the whole
    // apply failed. Resolve 'all' down to the single stale component when
    // only one needs updating.
    let target = component;
    if (component === 'all') {
      const stale = updates?.components.filter((c) => c.upToDate === false);
      if (stale && stale.length === 1) target = stale[0].id;
    }
    const label = target === 'all' ? t2('كل المكوّنات', 'all components') : target;
    const comp = updates?.components.find((c) => c.id === target);
    setUpdatesMsg(null);
    setUpdateConfirm({ component: target, label, toVersion: comp?.latest || 'latest' });
  };

  const confirmUpdate = () => {
    if (!updateConfirm) return;
    pendingUpdateComponent.current = updateConfirm.component;
    setUpdatesMsg(null);
    setUpdateConfirm(null);
    setPendingAction('apply-update');
  };

  // ── Unified identity confirmation ──
  const [pendingAction, setPendingAction] = useState<SensitiveAction | null>(null);
  const [reauthLoading, setReauthLoading] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  // ── Security activity ──
  const AUDIT_PAGE = 20;
  const [audit, setAudit] = useState<import('../api').AuditEntry[] | null>(null);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoadingMore, setAuditLoadingMore] = useState(false);

  useEffect(() => {
    getProvidersLockStatus()
      .then((r) => { setLockEnabled(r.enabled); setLockFetchError(false); })
      .catch(() => { setLockEnabled(null); setLockFetchError(true); });
    getAuditLog(AUDIT_PAGE, 0)
      .then((r) => { setAudit(r.entries || []); setAuditTotal(r.total || 0); })
      .catch(() => { setAudit([]); setAuditTotal(0); });
  }, []);

  const loadMoreAudit = async () => {
    if (!audit) return;
    setAuditLoadingMore(true);
    try {
      const r = await getAuditLog(AUDIT_PAGE, audit.length);
      setAudit((prev) => [...(prev || []), ...(r.entries || [])]);
      setAuditTotal(r.total || 0);
    } catch { /* ignore */ }
    setAuditLoadingMore(false);
  };

  // ════ Step 1 handlers: validate locally, then open the ReAuth dialog ════

  const beginSaveLock = (e: Event) => {
    e.preventDefault();
    if (!lockNewPw || !lockConfirmPw) {
      setLockMsg({ type: 'err', text: t2('أدخل كلمة مرور المزوّدين الجديدة وتأكيدها.', 'Fill in the new providers password and its confirmation.') });
      return;
    }
    if (lockNewPw !== lockConfirmPw) {
      setLockMsg({ type: 'err', text: t2('كلمتا مرور المزوّدين الجديدتان غير متطابقتين.', 'New providers passwords do not match.') });
      return;
    }
    if (lockNewPw.length < 6) {
      setLockMsg({ type: 'err', text: t2('يجب ألا تقل كلمة مرور المزوّدين عن 6 أحرف.', 'Providers password must be at least 6 characters.') });
      return;
    }
    setLockMsg(null);
    pendingLockPw.current = lockNewPw;
    setPendingAction('save-lock');
  };

  const beginDisableLock = () => setPendingAction('disable-lock');

  const beginExport = () => {
    setBackupMsg(null);
    setPendingAction('export');
  };

  const beginImport = async (e: Event) => {
    e.preventDefault();
    const input = document.getElementById('import-file') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      setBackupMsg({ type: 'err', text: t2('اختر ملف نسخة احتياطية بامتداد .json أولاً.', 'Choose a backup .json file first.') });
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.kind !== 'madar-backup' && parsed?.kind !== 'wsd-pro-backup') throw new Error(t2('ليس ملف نسخ احتياطي صالحاً.', 'Not a Madar backup file.'));
      pendingImportRef.current = parsed as BackupFile;
      setBackupMsg(null);
      setPendingAction('import');
    } catch (err: any) {
      setBackupMsg({ type: 'err', text: err.message || t2('ملف نسخة احتياطية غير صالح.', 'Invalid backup file.') });
    }
  };

  // ════ Step 2: the ReAuth dialog confirmed — execute the real operation ════

  const executeReauth = async (accountPassword: string) => {
    if (!pendingAction) return;
    setReauthLoading(true);
    setReauthError(null);

    const fail = (msg: string, keepOpen: boolean) => {
      if (keepOpen) {
        setReauthError(msg);
        return;
      }
      setPendingAction(null);
      if (pendingAction === 'save-lock' || pendingAction === 'disable-lock') {
        setLockMsg({ type: 'err', text: msg });
      } else if (pendingAction === 'apply-update') {
        setUpdatesMsg({ type: 'err', text: msg });
        // The panel may be stale (e.g. 409 — another update already running):
        // resync it so progress and disabled buttons reflect the real state.
        getUpdates()
          .then((r) => {
            setUpdates(r);
            if (r.components.some((c) => c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState))) {
              setApplyInFlight(true);
            }
          })
          .catch(() => {});
      } else {
        setBackupMsg({ type: 'err', text: msg });
      }
    };

    try {
      switch (pendingAction) {
        case 'save-lock': {
          const result = await setProvidersPassword(accountPassword, pendingLockPw.current);
          const wasEnabled = lockEnabled === true;
          setLockEnabled(true);
          setLockMsg({ type: 'ok', text: wasEnabled ? t2('تغيّرت كلمة مرور المزوّدين.', 'Providers password changed.') : t2('فُعّل قفل المزوّدين.', 'Providers lock enabled.') });
          setTimeout(() => setLockMsg(null), 4000);
          if (result.unlockToken) {
            setProvidersUnlock(result.unlockToken, result.expiresInSec || 1800);
          } else {
            clearProvidersUnlock();
          }
          pendingLockPw.current = '';
          setLockNewPw('');
          setLockConfirmPw('');
          break;
        }
        case 'disable-lock': {
          await removeProvidersPassword(accountPassword);
          setLockEnabled(false);
          setLockMsg({ type: 'ok', text: t2('عُطّل قفل المزوّدين.', 'Providers lock disabled.') });
          setTimeout(() => setLockMsg(null), 4000);
          clearProvidersUnlock();
          break;
        }
        case 'export': {
          const backup = await exportSettings(accountPassword);
          const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `madar-backup-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
          setBackupMsg({ type: 'ok', text: t2('نُزّلت النسخة الاحتياطية (مفاتيح API مستثناة عمداً).', 'Backup downloaded (API keys excluded by design).') });
          break;
        }
        case 'import': {
          const backup = pendingImportRef.current;
          if (!backup) throw new Error(t2('بيانات الاستيراد مفقودة — اختر الملف من جديد.', 'Import data is missing — pick the file again.'));
          const result = await importSettings(accountPassword, backup);
          const total = Object.values(result.imported || {}).reduce((s, n) => s + n, 0);
          setBackupMsg({
            type: 'ok',
            text: t2(`استُورد ${total} عنصراً، وتخطّى ${result.skipped} موجوداً. أعد إضافة مفاتيح مزوّدي API يدوياً.`, `Imported ${total} item(s), skipped ${result.skipped} existing. Re-add provider API keys manually.`),
          });
          const input = document.getElementById('import-file') as HTMLInputElement | null;
          if (input) input.value = '';
          setImportName('');
          pendingImportRef.current = null;
          break;
        }
        case 'apply-update': {
          await applyUpdates(accountPassword, pendingUpdateComponent.current);
          setApplyInFlight(true);
          // Nudge the sidebar's notification-dot probe so the 'applying'
          // state shows instantly instead of waiting for its next poll.
          window.dispatchEvent(new CustomEvent('wsd:updates-changed'));
          const label = pendingUpdateComponent.current === 'all' ? t2('كل المكوّنات', 'All components') : pendingUpdateComponent.current;
          setUpdatesMsg({ type: 'ok', text: t2(`بدأ تحديث ${label} — يُتابع التقدم أدناه.`, `${label} update started — progress is tracked below.`) });
          // The trigger button is now disabled, so ReAuthModal's focus-return
          // to it would land nowhere — move focus into the Updates panel
          // (first enabled control, else the panel box) after the dialog closes.
          setTimeout(() => {
            const panel = updatesPanelRef.current;
            if (!panel) return;
            const btn = panel.querySelector<HTMLElement>('button:not([disabled])');
            if (btn) btn.focus();
            else panel.focus();
          }, 50);
          break;
        }
      }
      setPendingAction(null);
      getAuditLog(AUDIT_PAGE, 0)
        .then((r) => { setAudit(r.entries || []); setAuditTotal(r.total || 0); })
        .catch(() => {});
    } catch (err: any) {
      const msg = err.message || t2('فشلت العملية.', 'Operation failed.');
      const isRetryable = err.status === 401 || err.status === 429 || (err.status === 400 && /password/i.test(msg));
      fail(msg, isRetryable);
    } finally {
      setReauthLoading(false);
    }
  };

  const reauthTitle = () => {
    if (pendingAction === 'disable-lock') return t2('تعطيل قفل المزوّدين', 'Disable Providers lock');
    if (pendingAction === 'save-lock') return lockEnabled ? t2('تغيير كلمة مرور المزوّدين', 'Change Providers password') : t2('تفعيل قفل المزوّدين', 'Enable Providers lock');
    if (pendingAction === 'import') return t2('استيراد نسخة احتياطية', 'Import backup');
    if (pendingAction === 'apply-update') return t2('اعتماد التحديث', 'Authorize update');
    return t2('تصدير نسخة احتياطية', 'Export backup');
  };

  const reauthDescription = () => {
    if (pendingAction === 'disable-lock') return t2('يزيل هذا كلمة المرور الثانية — أي مستخدم لهذه الجلسة سيستطيع فتح المزوّدين.', 'This removes the second password — anyone using this session will be able to open Providers.');
    if (pendingAction === 'apply-update') {
      const label = pendingUpdateComponent.current === 'all' ? t2('كل المكوّنات', 'all components') : pendingUpdateComponent.current;
      return t2(`جارٍ تحديث ${label}. أدخل كلمة مرور حسابك للاعتماد.`, `Updating ${label}. Enter your account password to authorize.`);
    }
    return t2('أدخل كلمة مرور حسابك لاعتماد هذا الإجراء.', 'Enter your account password to authorize this action.');
  };

  if (!isAdmin) return null;

  return (
    <div class="view">
      <div class="hero">
        <span class="hero-badge"><SettingsIcon width={12} height={12} /> {t('nav.settings')}</span>
        <h1 class="hero-title" style="font-size: 1.5rem">{t2('الإعدادات', 'Settings')}</h1>
        <p class="hero-sub">{t2('إعدادات المدير — الأمان والويب هوكات والتخزين والنسخ الاحتياطي.', 'Admin settings — security, webhooks, storage, backups.')}</p>
      </div>

      <SettingsNav items={SETTINGS} active={activeSec} onGo={gotoSection} />

      {/* Providers Security Lock — two-step flow */}
      <section class="panel settings-section" id="sec-security">
        <SectionHead
          icon={<KeyRound width={15} height={15} />}
          title={t2('أمان المزوّدين', 'Providers Security')}
          desc={t2('كلمة مرور ثانية اختيارية تحرس صفحة المزوّدين.', 'Optional second-layer password guarding the Providers page.')}
        />
        <div class="set-status">
          <span class="field-label">{t2('الحالة', 'Status')}</span>
          {lockFetchError ? (
            <span class="badge-off"><Loader2 width={11} height={11} class="icon spin" /> {t2('تعذّر التحقق — حاول التحديث', 'Could not check — try refreshing')}</span>
          ) : lockEnabled === null ? (
            <span class="inline-loading"><Loader2 width={12} height={12} class="icon spin" /> {t2('جارٍ التحقق…', 'Checking…')}</span>
          ) : lockEnabled ? (
            <span class="badge-ok"><Lock width={11} height={11} /> {t2('مفعّل · يبقى مفتوحاً 30 دقيقة بعد الدخول', 'Enabled · stays open 30 min after entry')}</span>
          ) : (
            <span class="badge-off"><LockOpen width={11} height={11} /> {t2('معطّل — المزوّدون مفتوحون أثناء الجلسة', 'Disabled — Providers open while signed in')}</span>
          )}
        </div>

        <form onSubmit={beginSaveLock}>
          <div class="set-grid2">
            <div>
              <label class="field-label">
                {lockEnabled ? t2('كلمة مرور المزوّدين الجديدة', 'New Providers password') : t2('ضبط كلمة مرور المزوّدين', 'Set Providers password')}
              </label>
              <input
                class="modern-input"
                type="password"
                placeholder={t2('6 أحرف على الأقل', 'Min 6 characters')}
                value={lockNewPw}
                onInput={(e: any) => setLockNewPw(e.currentTarget.value)}
              />
              {lockNewPw && <PwMeter pw={lockNewPw} />}
            </div>
            <div>
              <label class="field-label">{t2('تأكيد كلمة مرور المزوّدين', 'Confirm Providers password')}</label>
              <input
                class="modern-input"
                type="password"
                placeholder={t2('أعد كتابة كلمة مرور المزوّدين', 'Repeat providers password')}
                value={lockConfirmPw}
                onInput={(e: any) => setLockConfirmPw(e.currentTarget.value)}
              />
            </div>
          </div>

          {lockMsg && (
            <div class={lockMsg.type === 'ok' ? 'chat-save-msg' : 'login-error'} style="margin-top: 8px" role={lockMsg.type === 'ok' ? 'status' : 'alert'}>
              {lockMsg.text}
            </div>
          )}

          <div style="display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap;">
            <button class="btn-primary sm" type="submit">
              <span class="icon-wrap"><ShieldCheck width={13} height={13} /></span>
              {lockEnabled ? t2('تغيير كلمة مرور المزوّدين', 'Change Providers password') : t2('تفعيل القفل', 'Enable lock')}
            </button>
            {lockEnabled && (
              <>
                <button class="btn-ghost sm" type="button" onClick={async () => {
                  try {
                    await relockProviders();
                    clearProvidersUnlock();
                    setLockMsg({ type: 'ok', text: t2('قُفل على كل التبويبات والأجهزة.', 'Locked on all tabs and devices.') });
                  } catch {
                    setLockMsg({ type: 'err', text: t2('تعذّر قفل الأجهزة الأخرى.', 'Could not lock other devices.') });
                  }
                }}>
                  {t('nav.lockNow')}
                </button>
                <button class="btn-danger sm" type="button" onClick={beginDisableLock}>
                  {t2('تعطيل القفل', 'Disable lock')}
                </button>
              </>
            )}
          </div>
          <p class="settings-hint" style="margin-top:10px;">
            {t2('ستؤكد هويتك بكلمة مرور حسابك في الخطوة التالية.', 'You will confirm your identity with your account password in the next step.')}
          </p>
        </form>
      </section>

      {/* Notifications / Webhooks */}
      <section class="panel settings-section" id="sec-webhooks">
        <SectionHead
          icon={<BellRing width={15} height={15} />}
          title={t2('التنبيهات والويب هوكات', 'Notifications & Webhooks')}
        />
        <p class="settings-hint" style="margin-top:0">
          {t2('حوّل أحداث دورة حياة الحاويات والأعطال إلى رابط خارجي (Slack أو Discord أو Telegram أو صفحة حالة…). الخادم يكشف الأعطال حتى بلا متصفح مفتوح. عند ضبط سر توقيع، يحمل كل POST ترويسة ', 'Forward container lifecycle and crash events to an external URL (Slack, Discord, Telegram, a status page…). Crashes are detected by the server even when no browser is open. When a signing secret is set, every POST carries an ')}
          <code>X-Madar-Signature</code>
          {t2(' HMAC ليستطيع المستقبِلون التحقق من المرسل.', ' HMAC header so receivers can verify the sender.')}
        </p>

        {whMsg && (
          <div class={whMsg.type === 'ok' ? 'chat-save-msg' : 'login-error'} style="margin-bottom: 8px" role={whMsg.type === 'ok' ? 'status' : 'alert'}>
            {whMsg.text}
          </div>
        )}

        <>
          <div class="set-addbar">
            <input
              class="modern-input"
              placeholder={t2('اسم الويب هوك', 'Webhook name')}
              style="max-width: 190px"
              value={whName}
              onInput={(e: any) => setWhName(e.currentTarget.value)}
            />
            <input
              class="modern-input"
              placeholder="https://hooks.slack.com/…"
              style="flex: 1; min-width: 260px; max-width: 380px"
              value={whUrl}
              onInput={(e: any) => setWhUrl(e.currentTarget.value)}
            />
            <button class="btn-primary sm" onClick={whAdd}>
              <span class="icon-wrap"><Plus width={13} height={13} /></span> {t2('إضافة', 'Add')}
            </button>
          </div>

          {webhooks === null ? (
            <div class="dim" role="status">{t2('جارٍ تحميل الويب هوكات…', 'Loading webhooks…')}</div>
          ) : webhooks.length === 0 ? (
            <div class="set-empty">
              <BellRing width={18} height={18} class="icon" />
              <span>{t2('لا ويب هوكات — تظهر الأعطال وأحداث دورة الحياة داخل التطبيق رغم ذلك.', 'No webhooks — crashes and lifecycle events are still shown in-app.')}</span>
            </div>
          ) : (
            <div class="wh-list">
              {webhooks.map((w) => (
                <WhRow key={w.id} w={w} onChanged={(msg) => void whRefresh(msg)} onDelete={() => setWhDelete(w)} />
              ))}
            </div>
          )}
        </>
      </section>

      {/* Dashboard host-port configuration guide */}
      <section class="panel settings-section" id="sec-network">
        <SectionHead
          icon={<SettingsIcon width={15} height={15} />}
          title={t2('منفذ لوحة Madar', 'Madar dashboard port')}
          desc={t2(
            'غيّر منفذ المضيف المنشور للوحة وواجهة API. يظل منفذ التطبيق داخل الحاوية 3000.',
            'Configure the host-published port for the dashboard and API. The app still listens on port 3000 inside the container.',
          )}
        />
        {serverInfo ? (
          <>
            <div class="port-editor-grid">
              <div class="port-value-card">
                <span class="field-label">{t2('المنفذ المنشور حاليًا', 'Current published port')}</span>
                <strong class="port-value mono">{serverInfo.dashboardHostPort}</strong>
                <span class="port-value-help">{t2('منفذ التطبيق داخل الحاوية يبقى 3000.', 'The app continues to listen on port 3000 inside the container.')}</span>
              </div>
              <div class="port-input-card">
                <label class="field-label" for="dashboard-host-port">{t2('المنفذ المطلوب', 'Port you want to use')}</label>
                <input
                  id="dashboard-host-port"
                  class="modern-input"
                  type="number"
                  min={1024}
                  max={65535}
                  step={1}
                  inputMode="numeric"
                  disabled={portOperationBusy || ['queued', 'running', 'rolling_back'].includes(portOperation?.status ?? '')}
                  aria-invalid={dashboardPortDraft.length > 0 && !dashboardPortValid}
                  aria-describedby={dashboardPortDraft.length > 0 && !dashboardPortValid ? 'dashboard-port-error' : 'dashboard-port-help'}
                  value={dashboardPortDraft}
                  onInput={(e: any) => setDashboardPortDraft(e.currentTarget.value)}
                />
                {dashboardPortDraft.length > 0 && !dashboardPortValid ? (
                  <div id="dashboard-port-error" class="login-error" role="alert">
                    {dashboardPortNumber === serverInfo.embeddedProxyPort || dashboardPortNumber === 48765
                      ? t2('هذا المنفذ محجوز لخدمات Madar الداخلية.', 'This port is reserved for Madar internal services.')
                      : t2('أدخل رقمًا صحيحًا بين 1024 و65535.', 'Enter a whole number between 1024 and 65535.')}
                  </div>
                ) : (
                  <div id="dashboard-port-help" class="port-value-help">
                    {t2(
                      'اختر منفذًا غير محجوز بين 1024 و65535. سيفحص مدير المضيف توفره قبل تطبيق التغيير.',
                      'Choose an unreserved port between 1024 and 65535. The host manager checks whether it is available before applying the change.',
                    )}
                  </div>
                )}
              </div>
            </div>
            {portManagerAvailable === false ? (
              <div class="port-state port-state-neutral" role="status" style="margin-top:12px">
                {t2(
                  'التغيير التلقائي غير متاح في هذا التثبيت؛ لم يتم تعديل أي إعداد. يتطلب مدير المضيف الذي يثبّته Madar على Linux مع systemd.',
                  'Automatic changes are unavailable on this installation; no settings were changed. The host manager is provisioned by Madar on Linux deployments using systemd.',
                )}
              </div>
            ) : portManagerAvailable === null ? (
              <div class="dim" role="status" style="margin-top:12px">{t2('جارٍ التحقق من مدير المضيف…', 'Checking host manager…')}</div>
            ) : null}
            {portChangeError && <div class="login-error" role="alert" style="margin-top:10px">{portChangeError}</div>}
            {dashboardPortUnchanged ? (
              <div class="port-state port-state-neutral" role="status">
                {t2('هذا هو المنفذ الحالي؛ لا يوجد تغيير لتطبيقه.', 'This is already the active port. There is no change to apply.')}
              </div>
            ) : dashboardPortChanged ? (
              <div class="port-change-guide">
                <div class="port-state port-state-pending">
                  <div>
                    <strong>{t2(`التغيير المقترح: ${dashboardPortNumber}`, `Proposed port: ${dashboardPortNumber}`)}</strong>
                    <p>{t2(
                      'سيُحدّث Madar إعداد المضيف ويعيد إنشاء خدمة التطبيق فقط. ستنقطع اللوحة مؤقتًا، ويُعاد الإعداد تلقائيًا إذا فشل فحص الصحة.',
                      'Madar will update the host setting and recreate only the app service. The dashboard will be briefly unavailable, and the previous setting is restored automatically if the health check fails.',
                    )}</p>
                  </div>
                </div>
                {portManagerAvailable && !['queued', 'running', 'rolling_back'].includes(portOperation?.status ?? '') && (
                  <button class="btn-primary sm" onClick={() => { setPortChangeError(null); setPortChangeConfirm(true); }}>
                    {t2('تطبيق تغيير المنفذ', 'Apply port change')}
                  </button>
                )}
              </div>
            ) : null}
            {portOperation && (
              <div class={`port-state ${portOperation.status === 'failed' ? 'port-state-pending' : 'port-state-neutral'}`} role={portOperation.status === 'failed' ? 'alert' : 'status'} style="margin-top:12px">
                {['queued', 'running', 'rolling_back'].includes(portOperation.status) ? (
                  <>
                    <strong>{portOperation.status === 'rolling_back'
                      ? t2('جارٍ استعادة المنفذ السابق…', 'Restoring the previous port…')
                      : t2('جارٍ تغيير منفذ اللوحة…', 'Changing the dashboard port…')}</strong>
                    <span>{portStatusDisconnected
                      ? t2('جارٍ إعادة الاتصال أثناء إعادة تشغيل الخدمة.', 'Reconnecting while the app service restarts.')
                      : t2(`المنفذ ${portOperation.previousPort} ← ${portOperation.targetPort}`, `Port ${portOperation.previousPort} → ${portOperation.targetPort}`)}</span>
                  </>
                ) : portOperation.status === 'succeeded' ? (
                  <strong>{t2(`تم تغيير المنفذ إلى ${portOperation.targetPort}.`, `Dashboard port changed to ${portOperation.targetPort}.`)}</strong>
                ) : (
                  <div>
                    <strong>{portOperation.errorCode === 'rollback_failed'
                      ? t2('فشل التغيير والاستعادة التلقائية.', 'The change and automatic recovery both failed.')
                      : t2('فشل تغيير المنفذ؛ أُعيد المنفذ السابق.', 'Port change failed; the previous port was restored.')}</strong>
                    <p>{t2(`رمز الحالة: ${portOperation.errorCode || 'unknown'}`, `Status code: ${portOperation.errorCode || 'unknown'}`)}</p>
                  </div>
                )}
              </div>
            )}
          </>
        ) : portInfoError ? (
          <div class="login-error" role="alert">{portInfoError}</div>
        ) : (
          <div class="dim" role="status">{t2('جارٍ تحميل إعدادات المنفذ…', 'Loading port configuration…')}</div>
        )}
      </section>

      {/* Storage / disk usage */}
      <section class="panel settings-section" id="sec-storage">
        <SectionHead
          icon={<HardDrive width={15} height={15} />}
          title={t2('التخزين', 'Storage')}
          desc={t2('استخدام القرص عبر مساحات العمل وأرشيف اللقطات وDocker. لقطة للقراءة فقط — التحديث يجبر إعادة مسح.', 'Disk usage across workspaces, snapshot archives and Docker. Read-only snapshot — refresh forces a rescan.')}
          action={
            <button class="btn-ghost sm" onClick={refreshStorage} disabled={storageRefreshing}>
              {storageRefreshing ? <Loader2 width={13} height={13} class="icon spin" /> : <RefreshCw width={13} height={13} class="icon" />}
              {t2('تحديث', 'Refresh')}
            </button>
          }
        />
        {/* Storage refresh outcomes are announced here (single AT path). */}
        <span class="sr-only" role="status" aria-live="polite">{storageAnnounce}</span>
        {storageMsg && (
          <div class={storageMsg.type === 'ok' ? 'chat-save-msg' : 'login-error'} style="margin-bottom:8px">{storageMsg.text}</div>
        )}
        {storage == null ? (
          <div class="dim" role="status">{t2('جارٍ تحميل إحصاءات التخزين…', 'Loading storage metrics…')}</div>
        ) : (
          <>
            <div class="storage-totals">
              <div class="storage-total"><span>{t2('مساحات العمل', 'Workspaces')}</span><b>{fmtBytes(storage.totalWorkspaceBytes)}</b></div>
              <div class="storage-total"><span>{t2('أرشيف اللقطات', 'Snapshot archives')}</span><b>{fmtBytes(storage.totalSnapshotBytes)}</b></div>
              <div class="storage-total"><span>{t2('مجلد البيانات', 'Data directory')}</span><b>{fmtBytes(storage.dataDirBytes)}</b></div>
              <div class="storage-total"><span>{t2('الحاويات (قابلة للكتابة)', 'Containers (writable)')}</span><b>{fmtBytes(storage.containerWritableBytes)}</b></div>
              {storage.docker.system && (
                <div class="storage-total"><span>{t2('إجمالي Docker', 'Docker total')}</span><b>{fmtBytes(storage.docker.system.totalBytes)}</b></div>
              )}
            </div>
            <div class="set-caption">{t2('حسب المشروع', 'Per project')}</div>
            <div class="table-scroll">
              <table class="storage-table">
              <thead>
                <tr><th scope="col">{t2('المشروع', 'Project')}</th><th scope="col">{t2('مساحة العمل', 'Workspace')}</th><th scope="col">{t2('اللقطات', 'Snapshots')}</th><th scope="col">{t2('الحاوية', 'Container')}</th></tr>
              </thead>
              <tbody>
                {storage.projects.length === 0 && (
                  <tr><td colspan={4} class="dim">{t2('لا مشاريع — التخزين خامل.', 'No projects — storage is idle.')}</td></tr>
                )}
                {storage.projects.map((p) => (
                  <tr key={p.slug}>
                    <td class="storage-name"><HardDrive width={12} height={12} class="icon" /> {p.name}<span class="dim">{p.slug}</span></td>
                    <td>{fmtBytes(p.workspaceBytes)}{p.workspaceTruncated && (
                      <>
                        <span class="dim" style="margin-left:4px;font-size:0.7rem" title={t2('المسح توقّف قبل الانتهاء — الرقم تقريبي', 'Scan stopped early — size is a lower bound')} aria-hidden="true">{t2('جزئي', 'partial')}</span>
                        <span class="sr-only">{t2('المسح توقّف قبل الانتهاء — الرقم تقريبي', 'Scan stopped early — size is a lower bound')}</span>
                      </>
                    )}</td>
                    <td>{fmtBytes(p.snapshotBytes)}</td>
                    <td>{p.container ? fmtBytes(p.container.writableBytes) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            {storage.projects.some((p) => p.workspaceTruncated) && (
              <p class="dim" style="font-size:0.72rem;margin-top:8px">{t2('مسح مساحة عمل ما توقّف قبل الانتهاء — الأحجام المعروضة أصغر من الحقيقية (حد أدنى).', 'At least one workspace scan stopped early — the sizes shown are lower bounds.')}</p>
            )}
            {storage.docker.system && (
              <p class="settings-hint" style="font-size:0.72rem;margin-top:10px">
                {t2('إجماليات Docker — الصور ', 'Docker totals — images ')}
                {fmtBytes(storage.docker.system.imagesBytes)} · {t2('الحاويات', 'containers')} {fmtBytes(storage.docker.system.containersBytes)} ·
                {' '}{t2('الأحجام', 'volumes')} {fmtBytes(storage.docker.system.volumesBytes)} · {t2('ذاكرة البناء', 'build cache')} {fmtBytes(storage.docker.system.buildCacheBytes)}
              </p>
            )}
          </>
        )}
      </section>

      {/* Backup / Restore */}
      <section class="panel settings-section" id="sec-backup">
        <SectionHead
          icon={<DownloadCloud width={15} height={15} />}
          title={t2('النسخ الاحتياطي والاستعادة', 'Backup & Restore')}
          desc={t2('صدّر الوكلاء والجلسات وإعدادات المزوّدين وتفضيلات المحادثة كملف JSON.', 'Export agents, sessions, provider configs and chat preferences as JSON.')}
        />

        {backupMsg && (
          <div class={backupMsg.type === 'ok' ? 'chat-save-msg' : 'login-error'} style="margin-bottom: 8px" role={backupMsg.type === 'ok' ? 'status' : 'alert'}>
            {backupMsg.text}
          </div>
        )}

        <div class="set-cards2">
          <div class="set-card">
            <div class="set-card-head">
              <span class="set-card-icon"><Download width={14} height={14} /></span>
              <div>
                <div class="set-card-title">{t2('تصدير', 'Export')}</div>
                <div class="set-card-desc">{t2('ملف JSON جاهز للحفظ — يُستعاد لاحقاً عبر الاستيراد.', 'A JSON file you can keep — restore it later via Import.')}</div>
              </div>
            </div>
            <button class="btn-primary sm" onClick={beginExport} style="align-self:flex-start">
              <span class="icon-wrap"><Download width={13} height={13} /></span> {t2('تصدير نسخة احتياطية', 'Export backup')}
            </button>
          </div>
          <div class="set-card">
            <div class="set-card-head">
              <span class="set-card-icon"><Upload width={14} height={14} /></span>
              <div>
                <div class="set-card-title">{t2('استيراد', 'Import')}</div>
                <div class="set-card-desc">{t2('الاستيراد يدمج العناصر الجديدة فقط ويحافظ على الموجودة.', 'Import merges new items only — existing ones are kept.')}</div>
              </div>
            </div>
            <form onSubmit={beginImport} style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
              {/* The native control renders English UA strings ("Choose File" /
                  "No file chosen") inside the Arabic UI — a visible label drives
                  this hidden input instead; the name is echoed as a chip. */}
              <input
                id="import-file"
                type="file"
                accept=".json,application/json"
                class="sr-only"
                onChange={(e: any) => setImportName(e.currentTarget.files?.[0]?.name || '')}
              />
              <label class="btn-ghost sm" for="import-file">
                <span class="icon-wrap"><Upload width={13} height={13} /></span> {t2('اختر ملف نسخة احتياطية', 'Choose backup file')}
              </label>
              <span class={`file-chip mono${importName ? '' : ' empty'}`} title={importName || undefined}>
                {importName || t2('لم يُختر ملف', 'No file chosen')}
              </span>
              <button
                class="btn-primary sm"
                type="submit"
                disabled={!importName}
                title={importName ? undefined : t2('اختر ملفاً أولاً', 'Choose a file first')}
              >
                {t2('استيراد', 'Import')}
              </button>
            </form>
          </div>
        </div>

        <p class="settings-hint" style="margin-bottom:0">
          <strong>{t2('مفاتيح API لا تُضمّن أبداً.', 'API keys are never included.')}</strong>
        </p>
      </section>

      {/* Security Activity */}
      <section class="panel settings-section" id="sec-activity">
        <SectionHead
          icon={<ScrollText width={15} height={15} />}
          title={t2('النشاط الأمني', 'Security Activity')}
          desc={t2('أحدث الأحداث المتعلقة بالأمان (الأحدث أولاً، آخر 50).', 'Recent security-related events (newest first, last 50).')}
        />
        {audit === null ? (
          <div class="inline-loading" role="status"><Loader2 width={12} height={12} class="icon spin" /> {t('common.loading')}</div>
        ) : audit.length === 0 ? (
          <div class="set-empty">
            <ScrollText width={18} height={18} class="icon" />
            <span>{t2('لا نشاط مسجّل بعد.', 'No activity recorded yet.')}</span>
          </div>
        ) : (
          <AuditLog entries={audit} total={auditTotal} loadingMore={auditLoadingMore} onLoadMore={loadMoreAudit} />
        )}
      </section>

      {/* Updates (opencode + code-server) */}
      <section class="panel settings-section" id="sec-updates" ref={updatesPanelRef} tabIndex={-1}>
        <SectionHead
          icon={<DownloadCloud width={15} height={15} />}
          title={t2('التحديثات', 'Updates')}
          action={
            <button class="btn-ghost sm" onClick={doCheckUpdates} disabled={updatesChecking || applyInFlight}>
              {updatesChecking ? <Loader2 width={13} height={13} class="icon spin" /> : <RefreshCw width={13} height={13} class="icon" />}
              {t2('تحقق الآن', 'Check now')}
            </button>
          }
        />
        <p class="settings-hint" style="margin-top:0">
          {t2('حدّث opencode أو VS Code (code-server) في مكانه. تحديث المكوّن يعيد تشغيله فقط (~ثوانٍ) وتتصل جلساتك تلقائياً من جديد. التحديثات محفوظة وتُعاد تطبيقها تلقائياً بعد إعادة بناء الصورة (', 'Update opencode or VS Code (code-server) in place. Updating a component only restarts it (~seconds) — your sessions reconnect automatically. Updates are persisted and re-applied automatically after an image rebuild (')}
          <code>docker compose build</code>
          {t2(').', ').')}
          {updates && (
            <span style="display:block;margin-top:4px">
              {updates.checkedAt ? (
                <>{t2('آخر تحقق:', 'Last checked:')} <span class="mono">{new Date(updates.checkedAt).toLocaleTimeString(lang === 'ar' ? 'ar' : undefined)}</span></>
              ) : (
                t2('لم يُفحص بعد — اضغط «تحقق الآن».', 'Not checked yet — press “Check now”.')
              )}
            </span>
          )}
        </p>

        {updatesMsg && (
          <div class={updatesMsg.type === 'ok' ? 'chat-save-msg' : 'login-error'} style="margin-bottom: 8px" role={updatesMsg.type === 'ok' ? 'status' : 'alert'}>
            {updatesMsg.text}
          </div>
        )}

        {updates === null ? (
          updatesCheckError ? (
            <div style="margin-bottom:8px">
              <div class="upd-msg-err" role="alert" style="margin-bottom:8px">{updatesCheckError}</div>
              <button class="btn-ghost sm" onClick={retryLoadUpdates}>
                <RefreshCw width={13} height={13} class="icon" /> {t('common.retry')}
              </button>
            </div>
          ) : (
            <div class="dim" role="status">{t2('جارٍ التحقق من التحديثات…', 'Checking for updates…')}</div>
          )
        ) : updates.components.length === 0 ? (
          <div class="dim">{t2('لا مكوّنات أبلغ عنها الخادم.', 'No components reported by the server.')}</div>
        ) : (
          <>
            {updates.components.map((c: ComponentStatus) => {
              const running = c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState);
              const locked = c.upToDate === false && c.channelUnlocked === false;
              const lockReason = c.id === 'opencode'
                ? t2('إصدار رئيسي أحدث يتطلب تحديث Madar — هذه القناة مقيّدة.', 'A newer major version requires a Madar update — this channel is gated.')
                : t2('لا توجد نسخة مستقرة لهذه المنصة — القناة مقيّدة.', 'No stable build ships for this platform — this channel is gated.');
              const canUpdate = c.upToDate === false && !running && !applyInFlight && !locked;
              const updateTitle =
                c.upToDate === null
                  ? t2('السجل غير متاح — الإصدار مجهول', 'Registry unreachable — version unknown')
                  : locked
                    ? lockReason
                    : running || applyInFlight
                      ? t2('هناك تحديث قيد التشغيل بالفعل', 'An update is already running')
                      : c.upToDate === true
                        ? t2('محدّث بالفعل', 'Already up to date')
                        : t2('حدّث هذا المكوّن', 'Update this component');
              return (
                <div class="upd-card" key={c.id}>
                  <span class="upd-name">
                    <span class={`upd-dot ${c.upToDate === true ? 'good' : c.upToDate === false ? 'warn' : 'unknown'}`} />
                    {c.id === 'opencode' ? 'opencode' : 'VS Code'}
                  </span>
                  <span class="upd-version" title={t2('الإصدار الحالي', 'Current version')}>v{c.current || '—'}</span>
                  <span class="dim" aria-hidden="true">→</span>
                  <span class="upd-version" title={t2('أحدث إصدار', 'Latest version')}>{c.latest ? `v${c.latest}` : '—'}</span>
                  {c.upToDate === true && c.error && (
                    <span class="upd-pill-warn"><TriangleAlert width={11} height={11} /> {t2('محدّث — فشل سابق في السجل', 'Up to date — previous failure in log')}</span>
                  )}
                  {c.upToDate === true && !c.error && (
                    <span class="badge-ok"><CheckCircle2 width={11} height={11} /> {t2('محدّث', 'Up to date')}</span>
                  )}
                  {c.upToDate === false && (
                    <span class="upd-pill-warn">{t2('يتوفر تحديث', 'Update available')}</span>
                  )}
                  {c.upToDate === null && (
                    <span class="badge-off" title={updUnknownHint(c.id)}>{t2('مجهول — السجل غير متاح', 'Unknown — registry unreachable')}</span>
                  )}
                  <div style="flex:1" />
                  <button class="btn-primary sm" onClick={() => beginUpdate(c.id)} disabled={!canUpdate} title={updateTitle}>
                    {t2('تحديث', 'Update')}
                  </button>
                  {running && UPDATE_RUNNING_STATES.includes(c.applyState) && (
                    <ApplyProgress state={c.applyState} />
                  )}
                  {running && !UPDATE_RUNNING_STATES.includes(c.applyState) && (
                    <div class="upd-track"><span class="dim" style="font-size:0.7rem">{t2('جارٍ التحديث…', 'Updating…')}</span></div>
                  )}
                  {!running && c.bootReapply === 'running' && (
                    <div class="upd-track"><span class="dim" style="font-size:0.7rem">{t2('جارٍ إعادة تطبيق النسخة المحفوظة بعد الإقلاع…', 'Re-applying the saved version after boot…')}</span></div>
                  )}
                  {!running && c.applyState === 'ok' && c.bootReapply !== 'running' && c.bootReapply !== 'failed' && (
                    <div class="upd-msg-ok" role="status"><CheckCircle2 width={12} height={12} /> {t2('النسخة الجديدة تعمل الآن.', 'New version is live.')}</div>
                  )}
                  {!running && c.applyState === 'ok' && c.bootReapply === 'failed' && (
                    <div class="upd-msg-err" role="alert">
                      <TriangleAlert width={12} height={12} />{' '}
                      {t2(
                        `النسخة المحفوظة لم تُعَد تطبيقها بعد إعادة البناء${c.bootReapplyError ? ` — ${c.bootReapplyError}` : ''}. زر التحديث يعيد المحاولة يدوياً.`,
                        `The saved version was not re-applied after the rebuild${c.bootReapplyError ? ` — ${c.bootReapplyError}` : ''}. The Update button retries manually.`
                      )}
                    </div>
                  )}
                  {!running && c.applyState === 'failed' && (
                    <div class="upd-msg-err" role="alert">
                      {c.rolledBack === true
                        ? t2(`فشل التحديث — تراجع تلقائياً إلى ${c.current ? `v${c.current}` : 'النسخة السابقة'}.`, `Update failed — automatically rolled back to ${c.current ? `v${c.current}` : 'the previous version'}.`)
                        : c.rolledBack === false
                          ? t2('فشل التحديث وفشل التراجع أيضاً — راجع سجل التحديثات.', 'Update failed — rollback also failed. Check the update log.')
                          : c.error || t2('فشل التحديث — انظر سجلات الخادم.', 'Update failed — see server logs.')}
                      {c.rolledBack !== undefined && c.error && (
                        <span style="display:block;font-size:0.72rem;opacity:.9;margin-top:3px">{c.error}</span>
                      )}
                    </div>
                  )}
                  {!running && c.applyState === 'failed' && c.rolledBack === true && (
                    <div class="upd-msg-warn" role="status">
                      {t2('النسخة السابقة مستقرة — إعادة المحاولة آمنة.', 'The previous version is stable — retrying is safe.')}
                    </div>
                  )}
                  {!running && !['rollback', 'ok', 'failed'].includes(c.applyState) && locked && (
                    <div class="upd-msg-warn" role="status">{lockReason}</div>
                  )}
                  {!running && c.error && c.applyState !== 'failed' && (
                    <div class="upd-msg-err" role="alert">{c.error}</div>
                  )}
                </div>
              );
            })}

            {(() => {
              const allAvailable = updates.components.some((c) => c.upToDate === false);
              const allRunning = updates.components.some((c) => c.updateRunning || UPDATE_RUNNING_STATES.includes(c.applyState));
              const allLocked = updates.components.some((c) => c.upToDate === false && c.channelUnlocked === false);
              const canAll = allAvailable && !allRunning && !allLocked && !applyInFlight;
              const allTitle = !allAvailable
                ? t2('لا شيء للتحديث', 'Nothing to update')
                : allRunning
                  ? t2('هناك تحديث قيد التشغيل بالفعل', 'An update is already running')
                  : allLocked
                    ? t2('قناة أحد المكوّنات مقيّدة', 'A component channel is locked')
                    : t2('طبّق كل التحديثات المتاحة', 'Apply every available update');
              return (
                <div class="upd-card" style="margin-bottom:0;">
                  <span class="upd-name"><DownloadCloud width={13} height={13} class="icon" style="opacity:.6" /> {t2('كل المكوّنات', 'All components')}</span>
                  <span class="dim" style="font-size:0.72rem">{t2('طبّق كل التحديثات المتاحة', 'Apply every available update')}</span>
                  <div style="flex:1" />
                  <button class="btn-primary sm" onClick={() => beginUpdate('all')} disabled={!canAll} title={allTitle}>
                    {t2('تحديث الكل', 'Update all')}
                  </button>
                </div>
              );
            })()}
          </>
        )}

        <div style="margin-top:14px; border-top:1px solid var(--border); padding-top:12px;">
          <button class="btn-ghost sm" onClick={openUpdatesLog} aria-expanded={updLogOpen} aria-controls="updates-log">
            <ScrollText width={13} height={13} class="icon" /> {t2('سجل التحديثات', 'Update log')}
          </button>
          {updLogOpen && (
            <div style="margin-top:10px" aria-busy={updLogLoading}>
              {updLogLoading ? (
                <div class="inline-loading" role="status"><Loader2 width={12} height={12} class="icon spin" /> {t2('جارٍ التحميل…', 'Loading…')}</div>
              ) : updLogError ? (
                <div class="upd-msg-err" role="alert">{updLogError}</div>
              ) : updLog && updLog.log === '' ? (
                <div class="dim">{t2('لا سجل بعد — يظهر بعد أول عملية تحديث.', 'No log yet — entries appear after the first update.')}</div>
              ) : updLog ? (
                <>
                  <pre
                    id="updates-log"
                    class="mono scrollbar"
                    role="region"
                    tabIndex={0}
                    aria-label={t2('سجل التحديثات', 'Update log')}
                    style="margin:0; max-height:280px; overflow:auto; font-size:0.72rem; line-height:1.55; color:#e4e4e7; background:rgba(0,0,0,.35); border:1px solid rgba(255,255,255,.07); border-radius:8px; padding:10px 12px; white-space:pre-wrap; word-break:break-word; direction:ltr; unicodeBidi:isolate;"
                  >{updLog.log}</pre>
                  {updLog.truncated && (
                    <div class="settings-hint" style="margin-top:6px">
                      {t2('السجل طويل — عُرض آخر جزء فقط.', 'Log is long — only the tail is shown.')}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}
        </div>
      </section>

      {confirmedAdmin && <WorkspaceImagePanel />}

      {/* Performance measurements — real Navigation Timing + frame loads */}
      <PerfPanel />

      {/* About */}
      <section class="panel settings-section" id="sec-about">
        <SectionHead icon={<Info width={15} height={15} />} title={t2('حول', 'About')} />
        <div class="set-cards2">
          <div class="set-card">
            <div class="set-card-head">
              <span class="set-card-icon"><SettingsIcon width={14} height={14} /></span>
              <div>
                <div class="set-card-title">{t2('إصدار Madar', 'Madar version')}</div>
                <div class="set-card-desc">{t2('برنامج تجريبي — الميزات وصيغة البيانات قد تتغير', 'Beta software — features and data format may change')}</div>
              </div>
            </div>
            <span class="mono beta-chip" style="align-self:flex-start">{APP_VERSION}</span>
          </div>
          <div class="set-card">
            <div class="set-card-head">
              <span class="set-card-icon"><ScrollText width={14} height={14} /></span>
              <div>
                <div class="set-card-title">{t2('الرخصة', 'License')}</div>
                <div class="set-card-desc">{t2('مفتوح المصدر — استخدمه وطوّره بحرية.', 'Open source — use it and build on it freely.')}</div>
              </div>
            </div>
            <span class="mono meta-chip" style="align-self:flex-start">MIT</span>
          </div>
        </div>
      </section>

      {/* Delete webhook confirm modal */}
      <ConfirmModal
        open={!!whDelete}
        danger
        title={whDelete ? t2(`حذف الويب هوك '${whDelete.name}'؟`, `Delete webhook '${whDelete.name}'?`) : t2('حذف الويب هوك؟', 'Delete webhook?')}
        message={t2('سيتوقف تمرير أحداث الأعطال ودورة الحياة إلى هذا الرابط.', 'Crash and lifecycle events will stop being forwarded to this URL.')}
        confirmLabel={t('common.delete')}
        loading={whDeleting}
        onConfirm={whConfirmDelete}
        onCancel={() => setWhDelete(null)}
      />

      <ConfirmModal
        open={portChangeConfirm}
        title={t2(`تغيير منفذ اللوحة إلى ${dashboardPortNumber}؟`, `Change the dashboard port to ${dashboardPortNumber}?`)}
        message={t2(
          'ستتوقف اللوحة مؤقتًا أثناء إعادة إنشاء خدمة التطبيق. لن تتغير بياناتك أو المشاريع، وسيعيد Madar المنفذ السابق تلقائيًا إذا فشل فحص الصحة.',
          'The dashboard will be briefly unavailable while the app service is recreated. Your data and projects are not changed, and Madar automatically restores the previous port if the health check fails.',
        )}
        confirmLabel={t2('تأكيد التغيير', 'Confirm change')}
        loading={portOperationBusy}
        error={portChangeError}
        onConfirm={startPortChange}
        onCancel={() => { if (!portOperationBusy) setPortChangeConfirm(false); }}
      />

      {/* Update confirm modal — names the exact component + target version */}
      <ConfirmModal
        open={!!updateConfirm}
        title={updateConfirm && updateConfirm.component === 'all'
          ? t2('تحديث كل المكوّنات؟', 'Update all components?')
          : updateConfirm
            ? t2(`تحديث ${updateConfirm.label} إلى ${updateConfirm.toVersion}؟`, `Update ${updateConfirm.label} to ${updateConfirm.toVersion}?`)
            : t2('تحديث؟', 'Update?')}
        message={t2('يُعاد تشغيل المكوّن لبضع ثوانٍ وتتصل جلساتك تلقائياً من جديد.', 'The component restarts for a few seconds; your sessions reconnect automatically.')}
        confirmLabel={t2('تحديث', 'Update')}
        onConfirm={confirmUpdate}
        onCancel={() => setUpdateConfirm(null)}
      />

      {/* Combined identity confirmation */}
      <ReAuthModal
        open={pendingAction !== null}
        username={user?.username}
        loading={reauthLoading}
        error={reauthError}
        title={reauthTitle()}
        description={reauthDescription()}
        confirmLabel={t('common.confirm')}
        onConfirm={executeReauth}
        onCancel={() => { setPendingAction(null); setReauthError(null); pendingLockPw.current = ''; }}
      />
    </div>
  );
}
