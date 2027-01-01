/**
 * Chat.tsx
 * Madar — Team Chat. A WhatsApp-style workspace messenger:
 * manual team channels, per-project auto "project:<slug>" channels, and
 * direct 1:1 conversations. Text is sent over REST (single authoritative
 * write path); the WebSocket delivers live messages/typing/read/pin/presence.
 */
import { useEffect, useRef, useState, useMemo, useCallback } from 'preact/hooks';
import { Fragment, type ComponentChildren } from 'preact';
import { useHashLocation } from 'wouter/use-hash-location';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import {
  MessageCircle,
  Send,
  Search,
  Paperclip,
  X,
  Pin,
  Users as UsersIcon,
  Plus,
  Hash,
  FolderOpen,
  User as UserIcon,
  Loader2,
  Check,
  CheckCheck,
  Mic,
  Settings,
  Pencil,
  Trash2,
  File as FileIcon,
  FileCode2,
  FileText,
  FileArchive,
  FileImage,
  FileAudio,
  FileVideo,
  Menu,
  ChevronLeft,
  ChevronRight,
  ArrowDownToLine,
  Volume2,
  VolumeX,
  Smile,
  SmilePlus,
  Copy,
  MoreVertical,
  MessageSquareReply,
  BookOpen,
  UploadCloud,
  Lightbulb,
  ThumbsUp,
} from 'lucide-preact';
import {
  listChatChannels,
  listProjects,
  createChatChannel,
  openDirectChat,
  deleteChatChannel,
  getChatChannel,
  getChatMessages,
  sendChatMessage,
  pinChatMessage,
  markChatRead,
  uploadChatAttachment,
  chatAttachmentObjectUrl,
  revokeChatAttachmentObjectUrl,
  chatAttachmentText,
  searchChatMessages,
  searchAllChatMessages,
  updateChatChannelSettings,
  editChatMessage,
  deleteChatMessage,
  toggleChatReaction,
  listUsers,
  avatarUrl,
  type ChatChannel,
  type TeamChatMessage,
  type ChatAttachment,
  type GlobalChatSearchResult,
  type Project,
} from '../api';
import { Avatar } from '../components/Avatar';
import { ConfirmModal } from '../components/ConfirmModal';
import { VoiceNotePlayer } from '../components/VoiceNotePlayer';
import { AttachmentLightbox } from '../components/AttachmentLightbox';
import { useTeamChatSocket, type ChatSocketEvent } from '../useTeamChatSocket';
import { renderTeamMarkdown } from '../lib/markdown';
import { attachmentGroup, attachmentIcon, previewability } from '../lib/attachment-types';
import { daySeparatorKey, formatDayLabel, shouldGroup } from '../lib/chat-format';
import { buildIdeaText, ideaReplies, parseIdeaText } from '../lib/chat-ideas';
import {
  deriveChatIdeaStatus,
  loadChatIdeaStates,
  saveChatIdeaStatus,
  type ChatIdeaStatus,
} from '../lib/chat-idea-state';
import { buildCodeFence, CODE_LANGUAGES, detectCodeLanguage, codeLanguageInfo, normalizeCodeLanguage } from '../lib/chat-code-block';
import { useDocumentVisible } from '../lib/visibility';
import '../tchat.css';

interface ChatPresenceUser {
  id: string;
  username: string;
  role: string;
  displayName?: string;
  avatarExt?: 'png' | 'jpg' | 'webp';
}

interface ComposerState {
  text: string;
  replyTo?: TeamChatMessage;
  attachments: { id: string; name: string; size: number; kind: 'image' | 'file'; url?: string }[];
}

/** Mirrors the server caps in chat-team-core.ts so the client can pre-check. */
const MAX_MESSAGE_ATTACHMENTS = 5;
const MAX_ATTACHMENT_MB = 10;
const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024;
const COMPOSER_MAX_HEIGHT_PX = 120;

interface MentionDraft {
  start: number;
  end: number;
  query: string;
}

function findMentionDraft(text: string, caret: number): MentionDraft | null {
  const beforeCaret = text.slice(0, caret);
  const match = /(^|\s)@([\p{L}\p{N}][\p{L}\p{N}._-]{0,49})?$/u.exec(beforeCaret);
  if (!match) return null;
  return {
    start: beforeCaret.length - match[0].length + match[1].length,
    end: caret,
    query: match[2] || '',
  };
}

function channelLabel(c: ChatChannel, me: { id: string }): string {
  if (c.kind === 'project') return `# ${c.projectSlug}`;
  if (c.kind === 'channel') return `# ${c.name || 'channel'}`;
  const other = c.members.find((m) => m.userId !== me.id);
  return other ? (other.displayName || other.username) : 'Direct';
}

function channelSub(c: ChatChannel, me: { id: string }): string {
  if (c.kind === 'project') return c.projectSlug || '';
  if (c.kind === 'direct') {
    const others = c.members.filter((m) => m.userId !== me.id);
    return others.map((m) => m.username).join(', ');
  }
  return '';
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const now = Date.now();
  const sameDay = new Date(now).toDateString() === d.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtTyping(names: string[], ar: boolean): string {
  if (names.length === 0) return '';
  if (names.length === 1) return ar ? `${names[0]} يكتب…` : `${names[0]} is typing…`;
  if (names.length === 2) return ar ? `${names[0]} و ${names[1]} يكتبان…` : `${names[0]} and ${names[1]} are typing…`;
  return ar ? 'عدة أشخاص يكتبون…' : 'Several people are typing…';
}

/**
 * Short one-line preview for a message: its text, else the first attachment's
 * name (an image-only message must not render as a blank row), else `fallback`.
 */
function msgPreview(
  m: { text?: string; attachments?: { kind?: string; name?: string | null }[] },
  attachmentLabel: string,
): string {
  const text = (m.text || '').replace(/\s+/g, ' ').trim();
  if (m.text) {
    const idea = parseIdeaText(m.text);
    if (idea) return `💡 ${idea.title}`;
  }
  if (text) return text;
  const attachments = m.attachments;
  // No attachments and no text means the channel has no history yet — return ''
  // so the caller's `||` chain falls through to the channel-kind label.
  if (!attachments || attachments.length === 0) return '';
  const first = attachments[0];
  const icon = first?.kind === 'image' ? '🖼' : '📎';
  const firstName = (first?.name || '').trim();
  const more = attachments.length > 1 ? ` +${attachments.length - 1}` : '';
  return firstName ? `${icon} ${firstName}${more}` : attachmentLabel;
}

/**
 * `ChatChannel.lastMessage.attachments` arrives with the channels list; read it
 * defensively so the rail renders correctly whether or not the field is there.
 */
function lastMessageAttachments(c: ChatChannel): { id: string; name: string; kind: string }[] {
  const last = c.lastMessage as
    | { attachments?: { id: string; name: string; kind: string }[] }
    | null
    | undefined;
  const attachments = last?.attachments;
  return Array.isArray(attachments) ? attachments : [];
}

/** Localized WhatsApp-style day-separator label (Today/أمس/…). */
function formatDayLabelLocalized(key: string, lang: 'ar' | 'en'): string {
  if (key === 'today') return lang === 'ar' ? 'اليوم' : 'Today';
  if (key === 'yesterday') return lang === 'ar' ? 'أمس' : 'Yesterday';
  return formatDayLabel(key);
}

/** Rail glyph for non-direct channels (direct channels render an avatar). */
function channelGlyph(c: ChatChannel): ComponentChildren {
  if (c.kind === 'project') return <FolderOpen width={18} height={18} />;
  if (c.kind === 'channel') return <Hash width={18} height={18} />;
  return <UserIcon width={18} height={18} />;
}

function ideaStatusLabel(status: ChatIdeaStatus, ar: boolean): string {
  if (status === 'discussing') return ar ? 'قيد المناقشة' : 'Discussing';
  if (status === 'accepted') return ar ? 'مقبولة' : 'Accepted';
  if (status === 'rejected') return ar ? 'مرفوضة' : 'Rejected';
  return ar ? 'مفتوحة' : 'Open';
}

function projectInitials(name: string, slug: string): string {
  const source = (name || slug || 'project').trim();
  const words = source.split(/[\s_-]+/).filter(Boolean);
  if (words.length > 1) return words.slice(0, 2).map((word) => word[0]).join('').toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function projectLogoColor(slug: string): string {
  let hash = 0;
  for (const char of slug) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 58% 42%)`;
}

function ProjectChannelLogo({ project, slug, size = 40 }: { project?: Project; slug: string; size?: number }) {
  const name = project?.name || slug;
  const logoUrl = project?.logoUrl;
  return (
    <span
      class="tchat-project-logo"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        '--tchat-project-logo-bg': projectLogoColor(slug),
      } as any}
      title={name}
      aria-label={name}
    >
      {logoUrl
        ? <img src={logoUrl} alt="" onError={(e: Event) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
        : <span aria-hidden="true">{projectInitials(name, slug)}</span>}
    </span>
  );
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function snippetHtml(text: string, q: string, max = 140): string {
  if (!text) return '<span class="dim">📎 attachment</span>';
  const escaped = escapeHtml(text);
  if (!q) return escaped.length > max ? escaped.slice(0, max) + '…' : escaped;
  const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
  const match = re.exec(escaped);
  if (!match) return escaped.length > max ? escaped.slice(0, max) + '…' : escaped;
  const start = Math.max(0, match.index - 40);
  const end = Math.min(escaped.length, match.index + match[0].length + 80);
  let snippet = escaped.slice(start, end);
  if (start > 0) snippet = '…' + snippet;
  if (end < escaped.length) snippet = snippet + '…';
  return snippet.replace(re, '<mark class="tchat-search-hit">$1</mark>');
}

function PinnedMessageHeader({ 
  message, 
  onJump 
}: { 
  message: TeamChatMessage; 
  onJump: () => void 
}) {
  return (
    <div class="tchat-pinned-header" onClick={onJump} role="button" tabIndex={0} onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onJump(); } }}>
      <Pin width={13} height={13} class="icon" />
      <span class="tchat-pinned-author">{message.username}: </span>
      <span class="tchat-pinned-text">
        {(message.text || '').slice(0, 100) || '📎 attachment'}
        {message.text && message.text.length > 100 && '…'}
      </span>
    </div>
  );
}
/**
 * Whether an attachment may be rendered inside an <img>. The server classifies
 * images by CONTENT (magic bytes), so `kind` is authoritative; the extension
 * fallback only rescues older rows. SVG stays out on purpose — an untrusted
 * SVG is a document, not a picture — and HEIC/TIFF are not decodable by <img>.
 */
function isInlineImage(name: string, kind: string): boolean {
  return attachmentGroup(name, kind) === 'image' && !/\.svg$/i.test(name || '');
}

function AttachImage({ id, alt }: { id: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    chatAttachmentObjectUrl(id)
      .then((u) => { if (alive) setUrl(u); })
      .catch(() => {});
    return () => { 
      alive = false; 
      revokeChatAttachmentObjectUrl(id);
    };
  }, [id]);
  if (!url) return <div class="tchat-attachment-img"><span class="dim" style="display:flex;align-items:center;justify-content:center;height:120px;gap:6px"><Loader2 width={14} height={14} class="icon spin" />loading…</span></div>;
  return <img class="tchat-attachment-img" src={url} alt={alt} loading="lazy" />;
}

const FICO_BY_NAME: Record<string, any> = {
  FileCode2, FileText, FileArchive, FileImage, FileAudio, FileVideo, FileIcon,
};

/** Non-image attachment card: group icon + name + size + optional text preview. */
function FileAttachmentCard({ attachment }: { attachment: ChatAttachment }) {
  const { t, t2 } = useI18n();
  const group = attachmentGroup(attachment.name, attachment.kind);
  const iconName = attachmentIcon(group);
  const Fico = FICO_BY_NAME[iconName] || FileIcon;
  const pref = previewability(attachment.name, attachment.size);
  const [preview, setPreview] = useState<{ state: '' | 'loading' | 'ready' | 'error'; text: string }>({ state: '', text: '' });

  const togglePreview = () => {
    // Folded back — collapse without re-fetching (the text cache in api.ts
    // would reuse the promise anyway; the module cache never re-downloads).
    if (preview.state === 'ready') {
      setPreview({ state: '', text: '' });
      return;
    }
    if (preview.state === 'loading') return;
    setPreview({ state: 'loading', text: '' });
    chatAttachmentText(attachment.id)
      .then((text) => setPreview({ state: 'ready', text }))
      .catch(() => setPreview({ state: 'error', text: '' }));
  };

  return (
    <div class="tchat-attachment">
      <div class="tchat-attachment-file">
        <Fico width={14} height={14} class={`tchat-fico tchat-fico-${group}`} />
        <span class="tchat-file-name" title={attachment.name}>{attachment.name}</span>
        <span class="dim tchat-file-size">{fmtBytes(attachment.size)}</span>
        {pref === 'ok' ? (
          <button
            class="tchat-preview-btn"
            onClick={togglePreview}
            disabled={preview.state === 'loading'}
            aria-expanded={preview.state === 'ready'}
            aria-controls={`prev-${attachment.id}`}
          >
            {t('common.more') === 'More actions' ? 'Preview' : 'معاينة'}
          </button>
        ) : pref === 'too-big' ? (
          <span class="dim tchat-preview-too-big" title={t2('الملف كبير جداً للمعاينة', 'File too large to preview')}>{t2('كبير جداً', 'Too large')}</span>
        ) : null}
      </div>
      {pref === 'ok' && (
        <div class="tchat-preview-status" role="status" aria-live="polite">
          {preview.state === 'loading' && <>{t2('جارٍ التحميل…', 'loading…')}</>}
          {preview.state === 'error' && (
            <button class="tchat-preview-btn" onClick={togglePreview} aria-label={t2('إعادة محاولة المعاينة', 'Retry preview')}>{t2('خطأ · إعادة', 'Error · Retry')}</button>
          )}
        </div>
      )}
      {preview.state === 'ready' && preview.text !== '' && (
        <pre
          id={`prev-${attachment.id}`}
          class="tchat-file-preview"
          tabIndex={0}
          role="region"
          aria-label={t2('معاينة الملف', 'File preview')}
        >{preview.text}</pre>
      )}
    </div>
  );
}

/** Message attachment block — images grid/single + voice-first file cards. */
function MessageAttachments({ message, onOpenLightbox }: {
  message: TeamChatMessage;
  onOpenLightbox: (images: { id: string; name: string }[], index: number) => void;
}) {
  const { t2 } = useI18n();
  const atts = message.attachments || [];
  const images = atts.filter((a) => isInlineImage(a.name, a.kind));
  const rest = atts.filter((a) => !isInlineImage(a.name, a.kind));
  // Legacy rows may predate `name`; never render an empty label or alt text.
  const labelOf = (a: { name?: string | null }) => (a.name || '').trim() || t2('مرفق', 'Attachment');
  return (
    <>
      {images.length >= 2 && (
        <div class="tchat-attachment-grid">
          {images.map((img, i) => (
            <button
              class="tchat-grid-item"
              key={img.id}
              aria-label={t2(`فتح الصورة ${i + 1}: ${labelOf(img)}`, `Open image ${i + 1}: ${labelOf(img)}`)}
              onClick={() => onOpenLightbox(images, i)}
            >
              <AttachImage id={img.id} alt={labelOf(img)} />
            </button>
          ))}
        </div>
      )}
      {images.length === 1 && (
        <div class="tchat-attachment">
          <button class="tchat-img-btn" aria-label={t2(`فتح الصورة: ${labelOf(images[0])}`, `Open image: ${labelOf(images[0])}`)} onClick={() => onOpenLightbox(images, 0)}>
            <AttachImage id={images[0].id} alt={labelOf(images[0])} />
          </button>
        </div>
      )}
      {rest.map((a) =>
        /\.(webm|ogg|oga|m4a|mp3|wav)$/i.test(a.name || '') ? (
          <div class="tchat-attachment" key={a.id}>
            <VoiceNotePlayer attachmentId={a.id} attachmentName={a.name} />
          </div>
        ) : (
          <FileAttachmentCard key={a.id} attachment={a} />
        )
      )}
    </>
  );
}

function MessageStatus({ status }: { status?: TeamChatMessage['status'] }) {
  const { t2 } = useI18n();
  if (!status) return null;
  if (status === 'sent') return <Check width={12} height={12} class="tchat-msg-status" role="img" aria-label={t2('أُرسلت', 'Sent')} />;
  if (status === 'delivered') return <CheckCheck width={12} height={12} class="tchat-msg-status" role="img" aria-label={t2('وصلت', 'Delivered')} />;
  if (status === 'read') return <CheckCheck width={12} height={12} class="tchat-msg-status read" role="img" aria-label={t2('قُرئت', 'Read')} />;
  return null;
}

const ALL_REACTIONS = ['👍','❤️','😂','🎉','👀','✅','🔥','🙏','👎','😮','💯','🚀'];

/** Quick-reaction bar (WhatsApp hover strip) shown directly under the bubble. */
function QuickReactions({ onPick }: { onPick: (emoji: string) => void }) {
  const { t2 } = useI18n();
  return (
    <div class="tchat-quick-reactions" role="toolbar" aria-label={t2('تفاعلات سريعة', 'Quick reactions')}>
      {ALL_REACTIONS.slice(0, 6).map((e) => (
        <button key={e} class="tchat-quick-reaction" aria-label={e} onClick={() => onPick(e)}>{e}</button>
      ))}
    </div>
  );
}

/** Per-message action menu — contextmenu / long-press / the ⋮ button all feed it. */
function MessageContextMenu(props: {
  message: TeamChatMessage;
  mine: boolean;
  canDeleteMsg: boolean;
  canWrite: boolean;
  anchorRect: { top: number; bottom: number; left: number; right: number };
  onAction: (a: 'reply' | 'react' | 'pin' | 'copy' | 'edit' | 'delete', emoji?: string) => void;
  onClose: () => void;
}) {
  const { t2 } = useI18n();
  const { message, mine, canDeleteMsg, canWrite, anchorRect, onAction, onClose } = props;
  const isIdea = parseIdeaText(message.text) !== null;
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = el.getBoundingClientRect();
    const rtl = document.documentElement.dir === 'rtl';
    let top: number;
    if (anchorRect.top - r.height - 8 > 0) {
      top = anchorRect.top - r.height - 8; // above
    } else if (anchorRect.bottom + r.height + 8 < vh) {
      top = anchorRect.bottom + 8; // below
    } else {
      top = Math.max(8, Math.min(vh - r.height - 8, anchorRect.top));
    }
    const left = rtl
      ? Math.max(8, Math.min(vw - r.width - 8, anchorRect.left))
      : Math.max(8, Math.min(vw - r.width - 8, anchorRect.right - r.width));
    setPos({ top, left });
  }, [anchorRect]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const timer = window.setTimeout(() => {
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const items: { key: 'reply' | 'react' | 'pin' | 'copy' | 'edit' | 'delete'; label: string; icon: ComponentChildren; danger?: boolean; show: boolean }[] = [
    { key: 'reply', label: t2('رد', 'Reply'), icon: <MessageSquareReply width={15} height={15} />, show: canWrite },
    { key: 'react', label: t2('تفاعل', 'React'), icon: <SmilePlus width={15} height={15} />, show: canWrite },
    { key: 'pin', label: message.pinned ? t2('إلغاء التثبيت', 'Unpin') : t2('تثبيت', 'Pin'), icon: <Pin width={15} height={15} />, show: canWrite },
    { key: 'copy', label: t2('نسخ النص', 'Copy text'), icon: <Copy width={15} height={15} />, show: !!message.text },
    { key: 'edit', label: t2('تحرير', 'Edit'), icon: <Pencil width={15} height={15} />, show: mine && !isIdea },
    { key: 'delete', label: t2('حذف', 'Delete'), icon: <Trash2 width={15} height={15} />, danger: true, show: canDeleteMsg },
  ];
  const visible = items.filter((it) => it.show);
  if (!visible.length) return null;

  return (
    <div class="tchat-ctx-backdrop" onClick={onClose}>
      <div
        ref={ref}
        class="tchat-ctx-menu"
        role="menu"
        aria-label={t2('إجراءات الرسالة', 'Message actions')}
        style={pos ? { top: pos.top, left: pos.left, visibility: 'visible' } : { visibility: 'hidden' }}
        onClick={(e: MouseEvent) => e.stopPropagation()}
      >
        <div class="tchat-ctx-reactions" role="group" aria-label={t2('تفاعل سريع', 'Quick reaction')}>
          {ALL_REACTIONS.map((e) => (
            <button key={e} class="tchat-ctx-reaction" aria-label={e} title={e} onClick={() => onAction('react', e)}>{e}</button>
          ))}
        </div>
        {visible.map((it) => (
          <button
            key={it.key}
            role="menuitem"
            class={`tchat-ctx-item${it.danger ? ' danger' : ''}`}
            onClick={() => onAction(it.key)}
          >
            {it.icon}
            <span>{it.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Composer emoji keyboard: a small categorized emoji board for TYPING. */
function ComposerEmojiPanel({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const { t2 } = useI18n();
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const sections: { title: string; emojis: string[] }[] = [
    { title: t2('وجوه', 'Smileys'), emojis: ['😀','😂','🥲','😊','😍','😘','😉','🤗','🤔','😐','😴','😅','😎','🥳','😭','😡','🤝','🙏'] },
    { title: t2('إيماءات وكائنات', 'Gestures & objects'), emojis: ['👍','👎','👏','💪','🔥','✨','🎉','❤️','💔','✅','❌','⭐','💯','🚀','👀','📌','📎','💡'] },
    { title: t2('رموز', 'Symbols'), emojis: ['❓','❗','⚠️','⏰','📅','✔️','➕','➖','➗','💰','🔔','🔒','🔑','🖥️','📱','☕','🧠','🎯'] },
  ];

  return (
    <div class="tchat-emoji-panel-wrap" ref={wrapRef}>
      <div class="tchat-emoji-panel" role="dialog" aria-label={t2('إدراج إيموجي', 'Insert emoji')}>
        {sections.map((s) => (
          <div key={s.title} class="tchat-emoji-section">
            <div class="tchat-emoji-section-title">{s.title}</div>
            <div class="tchat-emoji-grid">
              {s.emojis.map((e) => (
                <button key={e} class="tchat-emoji-cell" aria-label={e} title={e} onMouseDown={(e: MouseEvent) => e.preventDefault()} onClick={() => onPick(e)}>{e}</button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EmojiPicker({ onSelect, onClose }: { onSelect: (emoji: string) => void; onClose: () => void }) {
  const { t2 } = useI18n();
  const ref = useEmojiPickerRef(onClose);
  return (
    <div class="tchat-emoji-picker" ref={ref} role="group" aria-label={t2('اختر تفاعلاً', 'Pick a reaction')}>
      {ALL_REACTIONS.map((e) => (
        <button
          key={e}
          class="tchat-emoji-option"
          aria-label={e}
          onClick={() => onSelect(e)}
        >
          {e}
        </button>
      ))}
    </div>
  );
}

function useEmojiPickerRef(onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onDown = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);
  return ref;
}

function MessageReactions({
  reactions,
  meId,
  onToggle,
  onPicker,
}: {
  reactions?: Record<string, string[]>;
  meId: string;
  onToggle: (emoji: string) => void;
  onPicker: () => void;
}) {
  const { t2 } = useI18n();
  const entries = reactions
    ? Object.entries(reactions).filter(([, ids]) => ids.length > 0).sort((a, b) => b[1].length - a[1].length)
    : [];
  return (
    <div class="tchat-reactions">
      {entries.map(([emoji, ids]) => {
        const mine = ids.includes(meId);
        const count = ids.length;
        return (
          <button
            key={emoji}
            class={`tchat-reaction-chip${mine ? ' mine' : ''}`}
            aria-pressed={mine}
            aria-label={`${emoji} ${count}${mine ? ', you reacted' : ''}`}
            onClick={() => onToggle(emoji)}
          >
            <span class="tchat-reaction-emoji">{emoji}</span>
            <span class="tchat-reaction-count">{count}</span>
          </button>
        );
      })}
      <button class="tchat-reaction-add" aria-label={t2('إضافة تفاعل', 'Add reaction')} onClick={onPicker} title={t2('إضافة تفاعل', 'Add reaction')}>
        <Plus width={12} height={12} />
      </button>
    </div>
  );
}

/** Local matchMedia hook — re-renders on breakpoint changes. */
function useMediaQuery(query: string, initial = false): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : initial
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    setMatches(mq.matches);
    mq.addEventListener?.('change', onChange);
    if (!mq.addEventListener) mq.addListener?.(onChange);
    return () => {
      mq.removeEventListener?.('change', onChange);
      if (!mq.removeEventListener) mq.removeListener?.(onChange);
    };
  }, [query]);
  return matches;
}

// ── Notification sound (short oscillator blip). Lazily created so the
// AudioContext costs nothing until the first message, and the context is
// unlocked by the first pointer/key interaction (browser autoplay policy).
let chatAudioCtx: AudioContext | null = null;
let lastSoundPlayedAt = 0;
const SOUND_MIN_GAP_MS = 500;
function getChatAudioCtx(): AudioContext | null {
  if (!chatAudioCtx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    chatAudioCtx = new AC();
  }
  if (chatAudioCtx.state === 'suspended') void chatAudioCtx.resume();
  return chatAudioCtx;
}
function playChatSound(): void {
  try {
    // Throttle: never fire two notification blips within 500ms — a burst of
    // messages (or a cross-channel chat_bump storm) must not machine-gun.
    const now = Date.now();
    if (now - lastSoundPlayedAt < SOUND_MIN_GAP_MS) return;
    lastSoundPlayedAt = now;
    const ctx = getChatAudioCtx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.setValueAtTime(660, t + 0.09);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.12, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.26);
  } catch {
    /* sound is best-effort — never break chat over a blocked AudioContext */
  }
}

export function Chat() {
  const { user } = useAuth();
  const { t, t2, lang } = useI18n();
  const ar = lang === 'ar';
  const meId = user?.id || '';
  const [, setLocation] = useHashLocation();
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [active, setActive] = useState<ChatChannel | null>(null);
  const [messages, setMessages] = useState<TeamChatMessage[]>([]);
  const [typing, setTyping] = useState<{ id: string; username: string }[]>([]);
  const [presence, setPresence] = useState<Map<string, ChatPresenceUser>>(new Map());
  const [composer, setComposer] = useState<ComposerState>({ text: '', attachments: [] });
  const [mentionDraft, setMentionDraft] = useState<MentionDraft | null>(null);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [guideOpen, setGuideOpen] = useState(false);
  const [viewerOnly, setViewerOnly] = useState(false);
  const [activeCanSend, setActiveCanSend] = useState<'everyone' | 'admins'>('everyone');
  const [canWrite, setCanWrite] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [searchedQuery, setSearchedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<TeamChatMessage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  // In-flight uploads. Send is blocked while > 0 so a message can never go out
  // without the attachment the user just picked.
  const [uploading, setUploading] = useState(0);
  // Outcome of the last attach attempt (paste / drop / picker), announced to
  // assistive tech and shown inline above the composer.
  const [attachNotice, setAttachNotice] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [error, setError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [newChannelName, setNewChannelName] = useState('');
  const [directOpen, setDirectOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChatChannel | null>(null);
  const [allUsers, setAllUsers] = useState<Awaited<ReturnType<typeof listUsers>>>([]);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [deleteMsgTarget, setDeleteMsgTarget] = useState<TeamChatMessage | null>(null);
  const [deletedNotice, setDeletedNotice] = useState('');
  const [lightbox, setLightbox] = useState<{ images: { id: string; name: string }[]; index: number } | null>(null);
  const [emojiPickerFor, setEmojiPickerFor] = useState<string | null>(null);
  const [composerToolsOpen, setComposerToolsOpen] = useState(false);
  const [projectBySlug, setProjectBySlug] = useState<Map<string, Project>>(new Map());
  const [ideaComposerOpen, setIdeaComposerOpen] = useState(false);
  const [ideaTitle, setIdeaTitle] = useState('');
  const [ideaDetails, setIdeaDetails] = useState('');
  const [ideaThreadId, setIdeaThreadId] = useState<string | null>(null);
  const [ideaStates, setIdeaStates] = useState<Record<string, ChatIdeaStatus>>({});
  const [ideaFilter, setIdeaFilter] = useState<'all' | ChatIdeaStatus>('all');
  const [codeBlockOpen, setCodeBlockOpen] = useState(false);
  const [codeLanguage, setCodeLanguage] = useState('plaintext');
  const [codeAutoDetect, setCodeAutoDetect] = useState(true);
  const [codeLanguageQuery, setCodeLanguageQuery] = useState('');
  const [codeText, setCodeText] = useState('');

  // ── WhatsApp-style interactions ──
  // Unified message action menu (contextmenu / long-press / ⋮ button all feed it)
  const [ctxMenu, setCtxMenu] = useState<{ msgId: string; rect: { top: number; bottom: number; left: number; right: number } } | null>(null);
  // Typing emoji keyboard for the composer
  const [emojiPanelOpen, setEmojiPanelOpen] = useState(false);
  // Missing-message counter on the jump-to-latest button
  const [missedCount, setMissedCount] = useState(0);
  // First unread message id for the "new messages" divider (from the REST list)
  const [newDividerId, setNewDividerId] = useState<string | null>(null);

  // ── Responsive layout: drawer rail on phones, collapsible rail on tablets
  const isTablet = useMediaQuery('(max-width: 1023px)');
  const isPhone = useMediaQuery('(max-width: 640px)');
  const [railOpen, setRailOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => localStorage.getItem('wsd.chat.railCollapsed') === '1');
  const effectiveRailCollapsed = isTablet && !isPhone && railCollapsed;

  // ── Load-earlier paging + jump-to-bottom FAB
  const [noMore, setNoMore] = useState(false);
  const [loadingEarly, setLoadingEarly] = useState(false);
  const [showJump, setShowJump] = useState(false);

  // ── Notifications: local unread tally (non-active channels), title + sound
  const docVisible = useDocumentVisible();
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('wsd.chat.sound') !== 'off');

  const railRef = useRef<HTMLDivElement | null>(null);
  const railRestoreRef = useRef<HTMLElement | null>(null);
  const burgerRef = useRef<HTMLButtonElement | null>(null);
  const modalsOpenRef = useRef(false);
  modalsOpenRef.current = createOpen || directOpen || guideOpen || ideaComposerOpen || codeBlockOpen;
  const messagesRef = useRef<TeamChatMessage[]>([]);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const unreadLocal = useRef<Map<string, Set<string>>>(new Map());
  const origTitleRef = useRef('');
  const docVisibleRef = useRef(true);
  const soundOnRef = useRef(true);
  const viewerOnlyRef = useRef(false);
  viewerOnlyRef.current = viewerOnly;
  const loadingEarlierRef = useRef(false);
  const noMoreRef = useRef(false);
  docVisibleRef.current = docVisible;
  soundOnRef.current = soundOn;
  messagesRef.current = messages;

  // ── Global search (across all channels)
  const [globalOpen, setGlobalOpen] = useState(false);
  const [globalQ, setGlobalQ] = useState('');
  const [globalResults, setGlobalResults] = useState<GlobalChatSearchResult[] | null>(null);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [globalError, setGlobalError] = useState(false);
  const [globalSearchType, setGlobalSearchType] = useState<'all' | 'idea' | 'reply' | 'attachment'>('all');
  const [channelFilter, setChannelFilter] = useState('');
  const globalReq = useRef(0);
  const globalDebounceRef = useRef<number | null>(null);
  const [pendingJump, setPendingJump] = useState<{ channelId: string; msgId: string } | null>(null);
  const pendingJumpRunRef = useRef<{ key: string; token: number } | null>(null);
  const jumpTokenRef = useRef(0);
  const searchBoxRef = useRef<HTMLInputElement | null>(null);
  const ideaThreadRestoreRef = useRef<HTMLElement | null>(null);

  // Channel switches close any open lightbox SYNCHRONOUSLY — a delayed effect
  // would retire the image URL after the messages already unmounted, leaving
  // the overlay on a revoked/blobless broken frame.
  const switchChannel = (id: string | null) => {
    jumpTokenRef.current += 1;
    pendingJumpRunRef.current = null;
    setPendingJump(null);
    setActiveId(id);
    setMentionDraft(null);
    setMentionActiveIndex(0);
    setLightbox(null);
    setEmojiPickerFor(null);
    setCtxMenu(null);
    setEmojiPanelOpen(false);
    setComposerToolsOpen(false);
    setIdeaThreadId(null);
    setIdeaComposerOpen(false);
    setIdeaStates(id ? loadChatIdeaStates(id) : {});
    setMissedCount(0);
    setNewDividerId(null);
    if (isPhone) setRailOpen(false);
    // Kill any ghost unread tally synchronously — the message is now on
    // screen, so the count must not linger until the next poll reconciles.
    if (id) {
      unreadLocal.current.delete(id);
      if (unreadTotal() === 0) document.title = origTitleRef.current || document.title;
    }
  };

  const requestMessageJump = (channelId: string, msgId: string) => {
    if (activeIdRef.current !== channelId) switchChannel(channelId);
    if (pendingJumpRunRef.current) {
      loadingEarlierRef.current = false;
      setLoadingEarly(false);
    }
    jumpTokenRef.current += 1;
    pendingJumpRunRef.current = null;
    setError('');
    setPendingJump({ channelId, msgId });
  };

  const openRail = () => {
    if (isPhone) setRailOpen(true);
    else {
      setRailCollapsed(false);
      localStorage.setItem('wsd.chat.railCollapsed', '0');
    }
  };

  const closeRail = () => setRailOpen(false);

  const toggleRailCollapsed = () => {
    const collapsing = isTablet && !isPhone && !railCollapsed;
    setRailCollapsed((c) => {
      const next = !c;
      localStorage.setItem('wsd.chat.railCollapsed', next ? '1' : '0');
      return next;
    });
    if (collapsing) {
      requestAnimationFrame(() => {
        const target = burgerRef.current
          || document.querySelector<HTMLButtonElement>('.tchat-browse-btn')
          || taRef.current;
        if (target) target.focus();
        else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
    }
  };

  const toggleSound = () => {
    setSoundOn((s) => {
      const next = !s;
      localStorage.setItem('wsd.chat.sound', next ? 'on' : 'off');
      return next;
    });
  };

  // Dialog focus management: move focus in on open, Escape closes, trap Tab,
  // restore focus to the opener when closed.
  const trapTab = (e: KeyboardEvent, container: HTMLElement | null) => {
    if (e.key !== 'Tab' || !container) return;
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')
    ).filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true');
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // Drawer focus management (ConfirmModal pattern): save the opening trigger,
  // move focus into the channel list, close on Escape, restore focus on close.
  useEffect(() => {
    if (!railOpen) return;
    railRestoreRef.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => {
      const first = railRef.current?.querySelector<HTMLElement>('.tchat-channel-row');
      (first || railRef.current)?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (railRef.current?.getAttribute('aria-modal') === 'true') trapTab(e, railRef.current);
      if (e.key !== 'Escape' || modalsOpenRef.current) return;
      e.preventDefault();
      setRailOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      // rAF: the rail may be mid-close — focus once the DOM has settled.
      requestAnimationFrame(() => {
        const target = burgerRef.current
          || (railRestoreRef.current?.isConnected ? railRestoreRef.current : null);
        target?.focus();
      });
      railRestoreRef.current = null;
    };
  }, [railOpen]);
  
  // ── Voice Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordTime, setRecordTime] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const discardRecordingRef = useRef(false);

  // ── New-channel / direct-message dialog focus management
  const createDialogRef = useRef<HTMLDivElement | null>(null);
  const directDialogRef = useRef<HTMLDivElement | null>(null);
  const guideDialogRef = useRef<HTMLDivElement | null>(null);
  const guideCloseRef = useRef<HTMLButtonElement | null>(null);
  const guideRestoreRef = useRef<HTMLElement | null>(null);
  const guideBtnRef = useRef<HTMLButtonElement | null>(null);
  const codeDialogRef = useRef<HTMLDivElement | null>(null);
  const codeLanguageRef = useRef<HTMLInputElement | null>(null);
  const codeTextRef = useRef<HTMLTextAreaElement | null>(null);
  const codeSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const dialogRestoreRef = useRef<HTMLElement | null>(null);

  const fileInput = useRef<HTMLInputElement | null>(null);
  // Slots claimed by uploads that have not landed in composer.attachments yet,
  // so two quick picks cannot exceed MAX_MESSAGE_ATTACHMENTS between them.
  const uploadReservedRef = useRef(0);
  // dragenter/dragleave fire for children too — count depth, not booleans.
  const dragDepthRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const settingsWrapRef = useRef<HTMLDivElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const globalSearchBtnRef = useRef<HTMLButtonElement | null>(null);
  const channelSearchBtnRef = useRef<HTMLButtonElement | null>(null);
  const fabWasVisibleRef = useRef(false);
  const firstOptionRef = useRef<HTMLButtonElement | null>(null);
  const settingsOpenByKeyRef = useRef(false);
  const skipScroll = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const channelsRef = useRef<ChatChannel[]>([]);
  channelsRef.current = channels;
  activeIdRef.current = activeId;
  const lastSeen = useRef<Map<string, string>>(new Map());
  // Long-press (touch) timer for the message context menu
  const lpTimer = useRef<number | null>(null);
  // Draft of the newest message per non-active channel — shows instantly on
  // the rail row while the REST poll (30s) reconciles unread counts.
  const lastMsgDraft = useRef<Map<string, { text: string; at: number }>>(new Map());
  // Per-message markdown cache: key = id + text + editedAt, cleared per channel,
  // so flips of local state (sending, editing) never re-parse 500 messages.
  const mdCache = useRef(new Map<string, string>());

  const unreadTotal = () => {
    let n = 0;
    for (const s of unreadLocal.current.values()) n += s.size;
    return n;
  };

  // Notification bump for a message landing in a NON-active channel: tally it
  // locally (deduped by message id), update the tab title when hidden, and
  // ping the sound toggle. The 30s channel-list poll reconciles authoritative
  // server unread counts.
  const bumpUnread = (channelId: string, msg: { id: string }) => {
    if (channelId === activeIdRef.current) return;
    let set = unreadLocal.current.get(channelId);
    if (!set) {
      set = new Set();
      unreadLocal.current.set(channelId, set);
    }
    if (set.has(msg.id)) return;
    set.add(msg.id);
    if (!docVisibleRef.current && unreadTotal() > 0) {
      document.title = `(${unreadTotal()}) Madar — Team Chat`;
    }
    if (soundOnRef.current) playChatSound();
  };

  const appendActiveMessage = (channelId: string, message: TeamChatMessage) => {
    if (activeIdRef.current !== channelId) return;
    setMessages((prev) => {
      if (prev.some((m) => m.id === message.id)) return prev;
      const max = Math.max(500, prev.length);
      return [...prev, message].slice(-max);
    });
    lastMsgDraft.current.delete(channelId);
    setChannels((prev) => {
      const next = prev.map((c) => {
        if (c.id !== channelId) return c;
        return { ...c, lastMessageAt: message.createdAt, unread: 0 };
      });
      next.sort((a, b) => new Date(b.lastMessageAt || b.createdAt).getTime() - new Date(a.lastMessageAt || a.createdAt).getTime());
      return next;
    });
  };

  // ── socket — one connection per session
  const onEvent = (ev: ChatSocketEvent) => {
    if (ev.type === 'subscribed') {
      if (ev.channelId === activeIdRef.current) {
        skipScroll.current = true;
        setMessages(ev.messages || []);
        setViewerOnly(ev.level === 'read');
        setActiveCanSend(ev.canSend === 'admins' ? 'admins' : 'everyone');
        // Server-resolved send permission wins when present: write-level does
        // not imply "may send" in an admins-locked channel.
        setCanWrite(typeof ev.maySend === 'boolean' ? ev.maySend : ev.level === 'write');
        requestAnimationFrame(() => requestAnimationFrame(() => { skipScroll.current = false; }));
      }
      return;
    }
    if (ev.type === 'channel_update') {
      // The rail row is updated for EVERY channel (its settings pill must not
      // go stale while another room is open); only the active channel's
      // composer state depends on this user's own send permission.
      setChannels((prev) =>
        prev.map((c) => (c.id === ev.channel.id ? { ...c, canSend: ev.channel.canSend } : c))
      );
      if (ev.channel.id === activeIdRef.current) {
        setActiveCanSend(ev.channel.canSend);
        // `viewerOnly`/`canWrite` are stale closure values here — derive from refs.
        setCanWrite(!viewerOnlyRef.current && (ev.channel.canSend !== 'admins' || canManageChannel()));
        setSettingsOpen(false);
      }
      return;
    }
    if (ev.type === 'access_revoked') {
      setChannels((prev) => prev.filter((c) => c.id !== ev.channelId));
      if (ev.channelId === activeIdRef.current) {
        switchChannel(null);
        setActive(null);
        setMessages([]);
        setTyping([]);
        setError(t2('لم تعد تملك صلاحية الوصول إلى هذه المحادثة', 'You no longer have access to this conversation'));
      }
      return;
    }
    if (ev.type === 'message') {
      const cid = ev.channel.id;
      if (cid === activeIdRef.current) {
        appendActiveMessage(cid, ev.message);
        return;
      }
      bumpUnread(cid, ev.message);
      lastMsgDraft.current.set(cid, { text: ev.message.text || '📎', at: Date.now() });
      setChannels((prev) => {
        const next = prev.map((c) => {
          if (c.id !== cid) return c;
          return {
            ...c,
            lastMessageAt: ev.message.createdAt,
            unread: (unreadLocal.current.get(cid)?.size ?? c.unread ?? 0),
          };
        });
        next.sort((a, b) => new Date(b.lastMessageAt || b.createdAt).getTime() - new Date(a.lastMessageAt || a.createdAt).getTime());
        return next;
      });
      return;
    }
    if (ev.type === 'chat_bump') {
      // Lightweight cross-channel notification frame (no full message body):
      // bump the local unread tally + title/sound; the channel list refresh
      // (poll + subscriptions) reconciles the authoritative server unread.
      bumpUnread(ev.channelId, ev.message);
      lastMsgDraft.current.set(ev.channelId, { text: ev.message.text || '📎', at: Date.now() });
      setChannels((prev) => {
        const next = prev.map((c) => {
          if (c.id !== ev.channelId) return c;
          const unread = (unreadLocal.current.get(ev.channelId)?.size ?? c.unread ?? 0);
          return { ...c, lastMessageAt: ev.message.createdAt, unread };
        });
        next.sort((a, b) => new Date(b.lastMessageAt || b.createdAt).getTime() - new Date(a.lastMessageAt || a.createdAt).getTime());
        return next;
      });
      return;
    }
    if (ev.type === 'typing' && ev.channelId === activeIdRef.current) {
      if (ev.user.username === user?.username) return;
      setTyping((prev) => {
        if (prev.some((t) => t.id === ev.user.id)) return prev;
        return [...prev, ev.user].slice(0, 3);
      });
      return;
    }
    if (ev.type === 'typing_stop' && ev.channelId === activeIdRef.current) {
      setTyping((prev) => prev.filter((t) => t.id !== ev.user.id));
      return;
    }
    if (ev.type === 'pin') {
      if (ev.channelId !== activeIdRef.current) return;
      setMessages((prev) =>
        prev.map((m) => (m.id === ev.msgId ? { ...m, pinned: ev.pinned } : m))
      );
      return;
    }
    if (ev.type === 'presence') {
      setPresence(new Map(ev.users.map((u) => [u.id, u])));
      return;
    }
    if (ev.type === 'read') {
      if (ev.channelId !== activeIdRef.current) return;
      // Nothing to render per-reader marks in V1 — the unread badge comes
      // from the REST list refresh. Keep the handler for future read-receipts.
      return;
    }
    if (ev.type === 'status_update') {
      if (ev.messageId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === ev.messageId ? { ...m, status: ev.newStatus } : m))
        );
      }
      return;
    }
    if (ev.type === 'message_updated') {
      if (ev.channelId === activeIdRef.current) {
        setMessages((prev) => prev.map((m) => (m.id === ev.message.id ? ev.message : m)));
      }
      return;
    }
    if (ev.type === 'channel_deleted') {
      // Lifecycle frame (server fans it to subscribers before dropping the
      // row). Without this the deleted room lingered in the rail until the
      // 30s list poll — and could keep receiving nothing while looking live.
      unreadLocal.current.delete(ev.channelId);
      setChannels((prev) => prev.filter((c) => c.id !== ev.channelId));
      if (ev.channelId === activeIdRef.current) {
        switchChannel(null);
        setActive(null);
        setMessages([]);
        setTyping([]);
        setError(t2('تم حذف هذه المحادثة', 'This conversation was deleted'));
      }
      return;
    }
    if (ev.type === 'pinned_update') {
      // The channel's primary pinned message moved (PUT /channels/:id/pin).
      setChannels((prev) =>
        prev.map((c) => (c.id === ev.channelId ? { ...c, pinnedMessageId: ev.pinnedMessageId } : c))
      );
      setActive((prev) =>
        prev && prev.id === ev.channelId ? { ...prev, pinnedMessageId: ev.pinnedMessageId } : prev
      );
      return;
    }
    if (ev.type === 'message_deleted') {
      if (ev.channelId === activeIdRef.current) {
        setMessages((prev) => prev.filter((m) => m.id !== ev.msgId));
        if (editingMsgId === ev.msgId) {
          setEditingMsgId(null);
          setEditText('');
        }
        setDeletedNotice(t2('تم حذف رسالة', 'Message deleted'));
        setTimeout(() => setDeletedNotice(''), 3000);
        requestAnimationFrame(() => {
          document.querySelector<HTMLTextAreaElement>('.tchat-textarea')?.focus();
        });
      }
      return;
    }
  };
  const sock = useTeamChatSocket(onEvent);
  const connectionLabel = sock.status === 'open'
    ? t2('متصل', 'Connected')
    : sock.status === 'reconnecting'
      ? t2('جارٍ إعادة الاتصال', 'Reconnecting')
      : t2('غير متصل', 'Offline');
  const soundLabel = soundOn
    ? t2('تعطيل صوت الإشعارات', 'Disable notification sound')
    : t2('تفعيل صوت الإشعارات', 'Enable notification sound');
  const railCollapseLabel = effectiveRailCollapsed
    ? t2('توسيع قائمة القنوات', 'Expand channel list')
    : t2('طي قائمة القنوات', 'Collapse channel list');

  // ── initial load
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [{ channels: chans }, users, projectResult] = await Promise.all([
          listChatChannels(),
          listUsers(),
          listProjects().catch(() => ({ projects: [] as Project[] })),
        ]);
        if (cancelled) return;
        setChannels(chans);
        setAllUsers(users);
        setProjectBySlug(new Map(projectResult.projects.map((project) => [project.slug, project])));
        const preferred = localStorage.getItem('wsd.chat.active') || (chans[0]?.id ?? null);
        if (preferred && chans.some((c) => c.id === preferred)) setActiveId(preferred);
        else if (chans[0]) setActiveId(chans[0].id);
      } catch (err) {
        if (!cancelled) setError('Failed to load channels');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, []);

  // Switching channels (above, in the rail/handlers) closes the lightbox —
  // synchronously, inside switchChannel, not via a delayed effect.

  // ── activate channel: subscribe + REST detail + history
  useEffect(() => {
    if (!activeId) return;
    localStorage.setItem('wsd.chat.active', activeId);
    // Switching channels abandons any in-flight recording and clears the
    // previous channel's messages immediately (no flicker of old content).
    cancelRecording();
    skipScroll.current = true;
    sock.subscribe(activeId);
    const known = channelsRef.current.find((c) => c.id === activeId);
    setActive(known || null);
    setTyping([]);
    setViewerOnly(false);
    setActiveCanSend(known?.canSend === 'admins' ? 'admins' : 'everyone');
    setCanWrite(true);
    setError('');
    setSettingsOpen(false);
    setSearchResults(null);
    setSearchQ('');
    setSearchedQuery('');
    setMessages([]);
    mdCache.current.clear();
    setComposer({ text: '', attachments: [] });
    // An upload still in flight belongs to the channel we just left; its result
    // is dropped below, so its reserved slot and busy flag must go with it or
    // Send would stay disabled in this new channel forever.
    setUploading(0);
    uploadReservedRef.current = 0;
    dragDepthRef.current = 0;
    setDropActive(false);
    setAttachNotice('');
    setEditingMsgId(null);
    setEditText('');
    setDeleteMsgTarget(null);
    setNoMore(false);
    setLoadingEarly(false);
    setShowJump(false);
    setMissedCount(0);
    // "New messages" divider: the REST list stamps firstUnreadId when there
    // are unread messages; plant the divider at the first unread message.
    setNewDividerId(known?.firstUnreadId || null);
    noMoreRef.current = false;
    loadingEarlierRef.current = false;
    let cancelled = false;
    void getChatChannel(activeId)
      .then((res) => {
        if (cancelled) return;
        const ch = res.channel;
        setActive(ch);
        setActiveCanSend(ch.canSend === 'admins' ? 'admins' : 'everyone');
        setCanWrite(ch.maySend ?? localCanWrite());
        setChannels((prev) =>
          prev.map((c) => (c.id === ch.id ? { ...(ch as ChatChannel), unread: c.unread } : c))
        );
      })
      .catch(() => {});
    // REST fallback seed: fills history even when the socket replay is slow
    // (or the socket is reconnecting). Guarded so it never clobbers the
    // authoritative `subscribed` replay once that lands.
    void getChatMessages(activeId, { limit: 100 })
      .then((res) => {
        if (cancelled) return;
        setMessages((prev) => (prev.length ? prev : res.messages || []));
        skipScroll.current = false;
      })
      .catch(() => {});
    return () => { cancelled = true; sock.unsubscribe(activeId); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Subscribe ONLY to the active channel (handled in the activate effect
  // above). The server skips the sender on `chat_bump`, so a message I send
  // never loops back as a full `message` frame → no self sound / self unread.
  // Cross-channel notifications ride on `chat_bump` (arrives for every
  // authorized client) + the 30s list poll reconciles authoritative counts.

  // Keep the channel list fresh (unread counts, lastMessageAt recency).
  useEffect(() => {
    let alive = true;
    const poll = () => {
      void listChatChannels().then(({ channels: chans }) => {
        if (!alive) return;
        const currentId = activeIdRef.current;
        if (currentId && !chans.some((c) => c.id === currentId)) {
          switchChannel(null);
          setActive(null);
          setMessages([]);
          setTyping([]);
          setError(t2('لم تعد تملك صلاحية الوصول إلى هذه المحادثة', 'You no longer have access to this conversation'));
        }
        setChannels(chans);
        chans.forEach((c) => { if ((c.unread || 0) === 0) unreadLocal.current.delete(c.id); });
      }).catch(() => {});
    };
    const t = setInterval(poll, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // ── Tab title: keep the app's own title around, show a live unread count
  // while this tab is hidden, and restore the original on visibility, when
  // the count hits zero, or on unmount.
  useEffect(() => {
    if (!origTitleRef.current) origTitleRef.current = document.title;
    return () => { document.title = origTitleRef.current; };
  }, []);

  useEffect(() => {
    if (docVisible || unreadTotal() === 0) {
      document.title = origTitleRef.current || document.title;
    } else {
      document.title = `(${unreadTotal()}) Madar — Team Chat`;
    }
  }, [docVisible, channels]);

  // Mark read whenever the active channel list changes (new messages).
  useEffect(() => {
    if (!activeId || !messages.length) return;
    const anchor = messages[messages.length - 1].id;
    if (lastSeen.current.get(activeId) === anchor) return;
    lastSeen.current.set(activeId, anchor);
    sock.sendRead(activeId, anchor);
    void markChatRead(activeId, anchor)
      .then(() => window.dispatchEvent(new Event('wsd:team-chat-read')))
      .catch(() => {});
    
    // Update unread count for active channel locally instead of full list refresh
    setChannels((prev) => 
      prev.map(c => c.id === activeId ? { ...c, unread: 0 } : c)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, activeId]);

  // Explicit "scroll to bottom" read receipt check
  useEffect(() => {
    const handleScroll = () => {
      const el = listRef.current;
      if (!el || !activeId || !messages.length) return;
      
      // Trigger when user is within 50px of the bottom
      if (el.scrollHeight - el.scrollTop <= el.clientHeight + 50) {
        const anchor = messages[messages.length - 1].id;
        if (lastSeen.current.get(activeId) === anchor) return;
        
        lastSeen.current.set(activeId, anchor);
        sock.sendRead(activeId, anchor);
        void markChatRead(activeId, anchor)
          .then(() => window.dispatchEvent(new Event('wsd:team-chat-read')))
          .catch(() => {});
      }
    };

    const el = listRef.current;
    el?.addEventListener('scroll', handleScroll);
    return () => el?.removeEventListener('scroll', handleScroll);
  }, [messages, activeId]);


  // scroll to bottom on message growth (only when the reader is near the
  // bottom); when the reader is scrolled away, count the arrival for the
  // jump-to-latest badge instead of yanking the view (WhatsApp behavior).
  const prevLastIdRef = useRef<string | null>(null);
  useEffect(() => {
    const el = listRef.current;
    const last = messages[messages.length - 1];
    const prevLast = prevLastIdRef.current;
    prevLastIdRef.current = last?.id ?? null;
    if (!el || skipScroll.current) return;
    const appended = !!last && !!prevLast && last.id !== prevLast;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (appended && dist > 60) {
      setMissedCount((c) => Math.min(c + 1, 999));
      return;
    }
    if (dist <= 50) el.scrollTop = el.scrollHeight;
  }, [messages, activeId]);

  // ── Load-earlier paging: prepend older history, preserving the reader's
  // distance from the bottom so the view doesn't jump when messages land.
  const loadEarlier = useCallback(() => {
    const cid = activeIdRef.current;
    if (!cid || loadingEarlierRef.current || noMoreRef.current) return;
    const anchorId = messagesRef.current[0]?.id;
    if (!anchorId) return;
    const el = listRef.current;
    const prevHeight = el ? el.scrollHeight : 0;
    const prevTop = el ? el.scrollTop : 0;
    loadingEarlierRef.current = true;
    setLoadingEarly(true);
    getChatMessages(cid, { limit: 200, before: anchorId })
      .then((res) => {
        const older = res.messages || [];
        if (!older.length) {
          noMoreRef.current = true;
          setNoMore(true);
          return;
        }
        setMessages((prevList) => {
          const have = new Set(prevList.map((m) => m.id));
          const fresh = older.filter((m) => !have.has(m.id));
          if (!fresh.length) return prevList;
          const merged = [...fresh, ...prevList];
          return merged.length > 2000 ? merged.slice(0, 2000) : merged;
        });
      })
      .catch(() => { /* transient — retry on the next scroll-up */ })
      .finally(() => {
        loadingEarlierRef.current = false;
        setLoadingEarly(false);
        // Double rAF (same style as the `subscribed` reset): the first frame
        // lets Preact commit the prepended DOM, the second restores the exact
        // distance from the bottom so the view never jumps.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const el2 = listRef.current;
            if (el2) el2.scrollTop = prevTop + (el2.scrollHeight - prevHeight);
          });
        });
      });
  }, []);

  const jumpToBottom = useCallback((instant = false) => {
    const el = listRef.current;
    if (!el) return;
    setMissedCount(0);
    el.scrollTo({
      top: el.scrollHeight,
      behavior: reducedMotion() || instant ? 'auto' : 'smooth',
    });
  }, []);

  // Scroll listener: drives the jump-to-bottom FAB and load-earlier paging.
  // Deps include `active`, not just activeId: on initial load the messages
  // list only renders after `setActive` (activate effect), so without `active`
  // here the listener would attach to a null listRef on first load and never
  // re-run — leaving the FAB dead for the auto-selected channel until a switch.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onScroll = () => {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowJump(dist > 120);
      if (el.scrollTop < 80) void loadEarlier();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [loadEarlier, loading, activeId, active]);

  // The FAB stays mounted (visibility:hidden) so it never leaves the DOM —
  // but if it disappears WHILE focused, redirect focus into the message list
  // instead of dropping it to <body> (a hidden+disabled button can't hold it).
  useEffect(() => {
    if (showJump) {
      fabWasVisibleRef.current = true;
      return;
    }
    const wasVisible = fabWasVisibleRef.current;
    fabWasVisibleRef.current = false;
    if (wasVisible && document.activeElement?.classList.contains('tchat-jump-bottom')) {
      listRef.current?.focus();
    }
  }, [showJump]);

  // clear typing indicators after a pause
  useEffect(() => {
    if (!typing.length) return;
    const t = setTimeout(() => setTyping([]), 4500);
    return () => clearTimeout(t);
  }, [typing]);

  // Composer auto-grow: fit the textarea to its content (cap at 120px), and
  // reset it whenever the draft is cleared or the channel switches.
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (composer.text) el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX)}px`;
  }, [composer.text, activeId]);

  // ── pendingJump: load older pages as needed, then scroll to the result
  useEffect(() => {
    if (!pendingJump) return;
    if (pendingJump.channelId !== activeId || active?.id !== pendingJump.channelId || loadingEarly) return;

    const key = `${pendingJump.channelId}:${pendingJump.msgId}`;
    const token = jumpTokenRef.current;
    if (pendingJumpRunRef.current?.key === key && pendingJumpRunRef.current.token === token) return;

    if (messagesRef.current.some((m) => m.id === pendingJump.msgId)) {
      jumpToMessage(pendingJump.msgId);
      setPendingJump(null);
      return;
    }
    if (!messagesRef.current.length) return;
    if (noMoreRef.current) {
      setPendingJump(null);
      setError(t2('تعذر العثور على الرسالة؛ ربما حُذفت.', 'Message not found; it may have been deleted.'));
      return;
    }

    const run = { key, token };
    pendingJumpRunRef.current = run;
    const isCurrent = () => jumpTokenRef.current === token && activeIdRef.current === pendingJump.channelId;
    const waitForRender = () => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    const loadTarget = async () => {
      loadingEarlierRef.current = true;
      setLoadingEarly(true);
      let cursor = messagesRef.current[0]?.id;
      try {
        while (isCurrent() && cursor) {
          const { messages: older = [] } = await getChatMessages(pendingJump.channelId, { limit: 200, before: cursor });
          if (!isCurrent()) return;
          if (!older.length) {
            noMoreRef.current = true;
            setNoMore(true);
            break;
          }

          const fresh = older.filter((m) => !messagesRef.current.some((loaded) => loaded.id === m.id));
          if (!fresh.length) {
            noMoreRef.current = true;
            setNoMore(true);
            break;
          }

          const list = listRef.current;
          const previousHeight = list?.scrollHeight ?? 0;
          const previousTop = list?.scrollTop ?? 0;
          setMessages((prev) => {
            const known = new Set(prev.map((m) => m.id));
            const unique = fresh.filter((m) => !known.has(m.id));
            return unique.length ? [...unique, ...prev].slice(-2000) : prev;
          });
          await waitForRender();
          if (!isCurrent()) return;
          if (listRef.current) {
            listRef.current.scrollTop = previousTop + (listRef.current.scrollHeight - previousHeight);
          }

          if (messagesRef.current.some((m) => m.id === pendingJump.msgId)) {
            jumpToMessage(pendingJump.msgId);
            setPendingJump(null);
            return;
          }

          const nextCursor = older[0]?.id;
          if (older.length < 200 || !nextCursor || nextCursor === cursor) {
            noMoreRef.current = true;
            setNoMore(true);
            break;
          }
          cursor = nextCursor;
        }

        if (isCurrent()) {
          setPendingJump(null);
          setError(t2('تعذر العثور على الرسالة؛ ربما حُذفت.', 'Message not found; it may have been deleted.'));
        }
      } catch (err) {
        if (isCurrent()) {
          setPendingJump(null);
          setError(err instanceof Error ? err.message : t2('تعذر تحميل الرسالة. حاول مرة أخرى.', 'Could not load the message. Try again.'));
        }
      } finally {
        if (isCurrent()) {
          loadingEarlierRef.current = false;
          setLoadingEarly(false);
        }
        if (pendingJumpRunRef.current === run) pendingJumpRunRef.current = null;
      }
    };
    void loadTarget();
  }, [messages.length, pendingJump, activeId, active, loadingEarly]);

  // ── Global search: debounced handler
  const doGlobalSearch = (q: string) => {
    if (globalDebounceRef.current !== null) clearTimeout(globalDebounceRef.current);
    globalDebounceRef.current = null;
    const reqId = ++globalReq.current;
    const query = q.trim();
    setGlobalResults(null);
    setGlobalError(false);
    if (query.length < 2) {
      setGlobalResults(null);
      setGlobalLoading(false);
      return;
    }
    setGlobalLoading(true);
    globalDebounceRef.current = window.setTimeout(() => {
      globalDebounceRef.current = null;
      void searchAllChatMessages(query)
        .then((res) => {
          if (reqId !== globalReq.current) return;
          setGlobalResults(res.results || []);
        })
        .catch(() => {
          if (reqId !== globalReq.current) return;
          setGlobalError(true);
        })
        .finally(() => {
          if (reqId === globalReq.current) setGlobalLoading(false);
        });
    }, 250);
  };

  const closeGlobalSearch = () => {
    globalReq.current += 1;
    if (globalDebounceRef.current !== null) clearTimeout(globalDebounceRef.current);
    globalDebounceRef.current = null;
    setGlobalOpen(false);
    setGlobalQ('');
    setGlobalResults(null);
    setGlobalError(false);
    setGlobalLoading(false);
    setGlobalSearchType('all');
  };

  const toggleGlobalSearch = () => {
    if (globalOpen) closeGlobalSearch();
    else {
      setGlobalOpen(true);
      requestAnimationFrame(() => searchBoxRef.current?.focus());
    }
  };

  // Clean up any in-flight voice recording on unmount.
  useEffect(() => {
    return () => {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      if (globalDebounceRef.current !== null) clearTimeout(globalDebounceRef.current);
      const rec = mediaRecorderRef.current;
      discardRecordingRef.current = true;
      if (rec && rec.state !== 'inactive') {
        try { rec.stop(); } catch { /* ignore */ }
      }
      mediaRecorderRef.current = null;
      setIsRecording(false);
    };
  }, []);

  // Escape cancels edit mode
  useEffect(() => {
    if (!editingMsgId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [editingMsgId]);

  useEffect(() => {
    if (!createOpen) return;
    dialogRestoreRef.current = document.activeElement as HTMLElement | null;
    const el = createDialogRef.current?.querySelector<HTMLElement>('input, button, [tabindex]:not([tabindex="-1"])');
    el?.focus();
  }, [createOpen]);

  useEffect(() => {
    if (!directOpen) return;
    dialogRestoreRef.current = document.activeElement as HTMLElement | null;
    const el = directDialogRef.current?.querySelector<HTMLElement>('.tchat-user-row') ||
      directDialogRef.current?.querySelector<HTMLElement>('button, [tabindex]:not([tabindex="-1"])');
    el?.focus();
  }, [directOpen]);

  useEffect(() => {
    if (!codeBlockOpen) return;
    dialogRestoreRef.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => codeLanguageRef.current?.focus());
  }, [codeBlockOpen]);

  useEffect(() => {
    if (codeBlockOpen) return;
    dialogRestoreRef.current?.focus?.();
  }, [codeBlockOpen]);

  useEffect(() => {
    if (!guideOpen) return;
    guideRestoreRef.current = document.activeElement as HTMLElement | null;
    guideCloseRef.current?.focus();
    return () => {
      requestAnimationFrame(() => {
        const target = guideRestoreRef.current;
        if (target?.isConnected) target.focus();
        guideRestoreRef.current = null;
      });
    };
  }, [guideOpen]);

  useEffect(() => {
    if (createOpen || directOpen) return;
    dialogRestoreRef.current?.focus?.();
    dialogRestoreRef.current = null;
  }, [createOpen, directOpen]);

  // Channel-settings popover: close on outside click, or Escape while the
  // focus is inside the wrap (A1/A5: restore focus to the trigger button).
  useEffect(() => {
    if (!settingsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!settingsWrapRef.current?.contains(e.target as Node)) setSettingsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && settingsWrapRef.current?.contains(document.activeElement)) {
        setSettingsOpen(false);
        settingsBtnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [settingsOpen]);

  // Focus the first menu option when the popover was opened via the keyboard
  // (APG Menu Button pattern — A2). Mouse-opened popovers keep focus on the
  // trigger button.
  useEffect(() => {
    if (!settingsOpen || !settingsOpenByKeyRef.current) return;
    settingsOpenByKeyRef.current = false;
    firstOptionRef.current?.focus();
  }, [settingsOpen]);

  const setIdeaStatus = (ideaId: string, status: ChatIdeaStatus) => {
    if (!activeId) return;
    saveChatIdeaStatus(activeId, ideaId, status);
    setIdeaStates((current) => ({ ...current, [ideaId]: status }));
    setDeletedNotice(t2(
      `تم تغيير حالة الفكرة إلى ${ideaStatusLabel(status, true)}`,
      `Idea status changed to ${ideaStatusLabel(status, false)}`,
    ));
  };

  const closeIdeaThread = () => {
    setIdeaThreadId(null);
    requestAnimationFrame(() => ideaThreadRestoreRef.current?.focus());
  };

  useEffect(() => {
    if (!ideaThreadId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeIdeaThread();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ideaThreadId]);

  useEffect(() => {
    if (!composerToolsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setComposerToolsOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [composerToolsOpen]);

  const createIdea = async () => {
    const channelId = activeId;
    const title = ideaTitle.trim();
    if (!channelId || !title || sending) return;
    setSending(true);
    setError('');
    try {
      const { message } = await sendChatMessage(channelId, {
        text: buildIdeaText(title, ideaDetails),
      });
      appendActiveMessage(channelId, message);
      setIdeaTitle('');
      setIdeaDetails('');
      setIdeaComposerOpen(false);
      setIdeaThreadId(message.id);
      focusComposer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create idea');
    } finally {
      setSending(false);
    }
  };

  const doSend = async () => {
    const channelId = activeId;
    if (!channelId || sending) return;
    // Uploads are uploaded-then-sent, never concurrently: refuse the send and
    // say why, so Enter is never silently swallowed while the composer looks ready.
    if (uploading > 0) {
      setAttachNotice(t2('انتظر انتهاء رفع المرفقات قبل الإرسال', 'Wait for the attachment upload to finish'));
      return;
    }
    const text = composer.text.trim();
    if (!text && !composer.attachments.length) return;
    setSending(true);
    setError('');
    try {
      const atts = composer.attachments.length
        ? composer.attachments.map((a) => ({ id: a.id, name: a.name }))
        : undefined;
      const { message } = await sendChatMessage(channelId, {
        text,
        replyTo: composer.replyTo?.id,
        attachments: atts,
      });
      appendActiveMessage(channelId, message);
      setComposer({ text: '', attachments: [] });
      setMentionDraft(null);
      focusComposer();
    } catch (err) {
      setError(err instanceof Error ? err.message : t2('فشل إرسال الرسالة', 'Failed to send message'));
    } finally {
      setSending(false);
    }
  };

  /**
   * Stages files into the composer. Every file is checked on its own (size, cap)
   * and uploaded on its own (`Promise.allSettled`), so one rejected file never
   * discards the files that did upload — the user keeps what worked and gets one
   * sentence naming what did not and why.
   */
  const onPickAttachments = async (files: FileList | File[] | null | undefined) => {
    const channelId = activeId;
    if (!channelId || !files) return;
    const incoming = Array.from(files);
    if (!incoming.length) return;

    const problems: string[] = [];
    const accepted: File[] = [];
    const tooBig: string[] = [];
    let skippedForCap = 0;
    // Slots left = cap − already staged − uploads claimed by an in-flight batch.
    let room = MAX_MESSAGE_ATTACHMENTS - composer.attachments.length - uploadReservedRef.current;

    for (const file of incoming) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        tooBig.push(file.name);
        continue;
      }
      if (room <= 0) {
        skippedForCap += 1;
        continue;
      }
      room -= 1;
      accepted.push(file);
    }

    if (tooBig.length) {
      problems.push(
        t2(
          `تجاوز الحجم (الحد ${MAX_ATTACHMENT_MB} م.ب): ${tooBig.join(', ')}`,
          `Too large (max ${MAX_ATTACHMENT_MB} MB): ${tooBig.join(', ')}`,
        ),
      );
    }
    if (skippedForCap) {
      problems.push(
        t2(
          `تم تجاهل ${skippedForCap} ملفاً — الحد ${MAX_MESSAGE_ATTACHMENTS} مرفقات لكل رسالة`,
          `${skippedForCap} file(s) skipped — ${MAX_MESSAGE_ATTACHMENTS} attachments per message max`,
        ),
      );
    }

    if (!accepted.length) {
      setAttachNotice(problems.join(' · '));
      return;
    }

    uploadReservedRef.current += accepted.length;
    setUploading((n) => n + accepted.length);
    setAttachNotice('');

    const settled = await Promise.allSettled(
      accepted.map(async (file) => {
        const { attachment } = await uploadChatAttachment(channelId, file);
        return attachment;
      }),
    );

    uploadReservedRef.current = Math.max(0, uploadReservedRef.current - accepted.length);
    setUploading((n) => Math.max(0, n - accepted.length));

    const staged: ComposerState['attachments'] = [];
    const failed: string[] = [];
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const a = result.value;
        staged.push({ id: a.id, name: a.name, size: a.size, kind: a.kind });
        return;
      }
      const file = accepted[index];
      const reason = result.reason instanceof Error && result.reason.message
        ? result.reason.message
        : t2('خطأ غير معروف', 'unknown error');
      failed.push(t2(`فشل رفع ${file.name}: ${reason}`, `Upload failed for ${file.name}: ${reason}`));
    });

    // A channel switch while the upload was in flight resets the composer; those
    // attachments belong to the OLD channel, so they are dropped, not appended
    // into a conversation that never staged them.
    if (activeIdRef.current !== channelId) return;

    if (staged.length) {
      setComposer((c) => ({
        ...c,
        attachments: [...c.attachments, ...staged].slice(0, MAX_MESSAGE_ATTACHMENTS),
      }));
    }
    const allProblems = [...problems, ...failed];
    if (allProblems.length) setAttachNotice(allProblems.join(' · '));
  };

  /** Pasted files (a screenshot, a copied image) stage as attachments; text pastes normally. */
  const onPasteAttachments = (e: ClipboardEvent) => {
    const files: File[] = [];
    // `files` is the well-supported path; `items` covers browsers/clients that
    // expose a pasted image only as a file item (screenshots on some Linux DEs).
    const direct = e.clipboardData?.files;
    if (direct && direct.length) {
      for (let i = 0; i < direct.length; i += 1) files.push(direct[i]);
    } else {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.length) return;
    // Only swallow the paste when it actually carried files — plain text paste
    // must reach the textarea untouched.
    e.preventDefault();
    void onPickAttachments(files);
  };

  const createChannel = async () => {
    const name = newChannelName.trim();
    if (!name) return;
    setError('');
    try {
      const { channel } = await createChatChannel(name);
      setChannels((prev) => [...prev, channel as unknown as ChatChannel]);
      switchChannel(channel.id);
      setCreateOpen(false);
      setNewChannelName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create channel');
    }
  };

  const startDirect = async (withId: string) => {
    setError('');
    try {
      const { channel } = await openDirectChat(withId);
      setChannels((prev) => {
        if (prev.some((c) => c.id === channel.id)) return prev;
        return [...prev, channel as unknown as ChatChannel];
      });
      switchChannel(channel.id);
      setDirectOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open conversation');
    }
  };

  const runDelete = async () => {
    if (!deleteTarget) return;
    setError('');
    try {
      await deleteChatChannel(deleteTarget.id);
      unreadLocal.current.delete(deleteTarget.id);
      if (unreadTotal() === 0) document.title = origTitleRef.current || document.title;
      let rest: ChatChannel[] = [];
      setChannels((prev) => {
        rest = prev.filter((c) => c.id !== deleteTarget.id);
        return rest;
      });
      if (activeId === deleteTarget.id) {
        switchChannel(rest[0]?.id || null);
      }
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete channel');
    }
  };

  const togglePin = async (m: TeamChatMessage) => {
    if (!activeId) return;
    setError('');
    try {
      await pinChatMessage(activeId, m.id, !m.pinned);
      // optimistic — the ws pin frame also reconciles
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, pinned: !m.pinned } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle pin');
    }
  };

  const startEdit = (m: TeamChatMessage) => {
    setEditingMsgId(m.id);
    setEditText(m.text);
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('.tchat-edit-textarea');
      if (ta) { ta.focus(); ta.select(); }
    });
  };

  const cancelEdit = () => {
    setEditingMsgId(null);
    setEditText('');
  };

  const doEdit = async () => {
    if (!activeId || !editingMsgId) return;
    const trimmed = editText.trim();
    if (!trimmed) return;
    const orig = messages.find((m) => m.id === editingMsgId);
    if (orig && trimmed === orig.text) { cancelEdit(); return; }
    setError('');
    try {
      await editChatMessage(activeId, editingMsgId, trimmed);
      setEditingMsgId(null);
      setEditText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to edit message');
    }
  };

  const doDeleteMessage = async () => {
    if (!activeId || !deleteMsgTarget) return;
    setError('');
    try {
      await deleteChatMessage(activeId, deleteMsgTarget.id);
      setDeleteMsgTarget(null);
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.tchat-textarea')?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete message');
    }
  };

  const doToggleReaction = async (msgId: string, emoji: string) => {
    if (!activeId) return;
    // optimistic: toggle locally
    setMessages((prev) => prev.map((m) => {
      if (m.id !== msgId) return m;
      const reactions = { ...(m.reactions || {}) };
      const ids = reactions[emoji] ? [...reactions[emoji]] : [];
      const idx = ids.indexOf(meId);
      if (idx >= 0) ids.splice(idx, 1); else ids.push(meId);
      if (ids.length) reactions[emoji] = ids; else delete reactions[emoji];
      return { ...m, reactions };
    }));
    try {
      await toggleChatReaction(activeId, msgId, emoji);
      // WS message_updated will deliver the authoritative version.
    } catch (err) {
      // On failure the WS broadcast of the authoritative state will reconcile.
      setError(err instanceof Error ? err.message : 'Failed to react');
    }
  };

  const doSearch = async () => {
    if (!activeId || !searchQ.trim()) return;
    const query = searchQ.trim();
    setError('');
    try {
      const { messages: found } = await searchChatMessages(activeId, query);
      setSearchResults(found);
      setSearchedQuery(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    }
  };

  const startRecording = async () => {
    if (!activeId || sending) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      discardRecordingRef.current = false;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        stream.getTracks().forEach(t => t.stop());
        if (discardRecordingRef.current) return;
        await sendVoiceNote(blob);
      };

      recorder.start();
      setIsRecording(true);
      setRecordTime(0);
      timerRef.current = window.setInterval(() => setRecordTime(t => t + 1), 1000);
    } catch (err: any) {
      // Distinguish a hard denial (NotAllowedError) from other failures.
      setError(err?.name === 'NotAllowedError' || err?.name === 'SecurityError'
        ? t2('تم رفض الوصول إلى المايكروفون', 'Microphone access denied')
        : t2('تعذّر بدء التسجيل', 'Could not start recording'));
    }
  };

  // Tap-to-stop (WhatsApp-style): send the recording. `stopRecording` only
  // tears down the timer — `recorder.onstop` does the actual send.
  const stopRecording = () => {
    if (!isRecording || !mediaRecorderRef.current) return;
    mediaRecorderRef.current.stop();
    setIsRecording(false);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  // Abandon an in-flight recording without sending it (X button / unmount /
  // channel switch). Discard first, then stop — `onstop` checks the flag.
  const cancelRecording = () => {
    discardRecordingRef.current = true;
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try { rec.stop(); } catch { /* ignore */ }
    }
    mediaRecorderRef.current = null;
    setIsRecording(false);
    setRecordTime(0);
  };

  const sendVoiceNote = async (blob: Blob) => {
    const channelId = activeId;
    if (!channelId) return;
    setSending(true);
    setError('');
    try {
      const file = new File([blob], `voice-${Date.now()}.webm`, { type: 'audio/webm' });
      const { attachment } = await uploadChatAttachment(channelId, file);
      const { message } = await sendChatMessage(channelId, {
        text: '',
        attachments: [{ id: attachment.id, name: attachment.name }],
      });
      appendActiveMessage(channelId, message);
    } catch (err) {
      setError(err instanceof Error ? err.message : t2('فشل إرسال الرسالة الصوتية', 'Failed to send voice note'));
    } finally {
      setSending(false);
    }
  };

  const jumpToMessage = (id: string) => {
    const el = document.getElementById(`msg-${id}`);
    if (el) {
      skipScroll.current = true;
      el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
      el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
      el.classList.add('tchat-msg-highlight');
      setTimeout(() => {
        el.classList.remove('tchat-msg-highlight');
        skipScroll.current = false;
      }, 1000);
    }
  };
  
  const otherDirectName = (c: ChatChannel): string => {
    const other = c.members.find((m) => m.userId !== meId);
    return other ? (other.displayName || other.username) : 'them';
  };

  const canDelete = (c: ChatChannel) => {
    if (c.kind === 'project') return user?.role === 'admin';
    if (c.kind !== 'channel') return false;
    return user?.role === 'admin' || c.createdBy === meId;
  };

  const canManageChannel = () => {
    if (!active || active.kind !== 'channel') return false;
    return user?.role === 'admin' || active.createdBy === meId || active.members?.some((m) => m.userId === meId && m.role === 'admin');
  };

  // Server-resolved write permission (`maySend`) is authoritative once the
  // channel detail/subscribe lands; `localCanWrite` is only a fallback and
  // for instant re-derivation on `channel_update`.
  const localCanWrite = () => !viewerOnly && (activeCanSend !== 'admins' || canManageChannel());
  const userCanWrite = () => canWrite;

  /** True when the drag payload carries files — a text/selection drag stays native. */
  const dragHasFiles = (e: DragEvent) => {
    const types = e.dataTransfer?.types;
    return !!types && Array.prototype.indexOf.call(types, 'Files') !== -1;
  };

  const onPaneDragEnter = (e: DragEvent) => {
    if (!dragHasFiles(e)) return;
    // Never let a file drop navigate the SPA away.
    e.preventDefault();
    dragDepthRef.current += 1;
    if (userCanWrite()) setDropActive(true);
  };

  const onPaneDragOver = (e: DragEvent) => {
    if (!dragHasFiles(e)) return;
    // Without preventDefault the browser refuses the drop and opens the file.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = userCanWrite() ? 'copy' : 'none';
  };

  const onPaneDragLeave = () => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDropActive(false);
  };

  const onPaneDrop = (e: DragEvent) => {
    dragDepthRef.current = 0;
    setDropActive(false);
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    if (!userCanWrite()) {
      setAttachNotice(t2('لا يمكنك إرفاق ملفات في هذه المحادثة', 'You cannot attach files to this conversation'));
      return;
    }
    const list = e.dataTransfer?.files;
    const files = list && list.length ? Array.from(list) : [];
    if (!files.length) {
      setAttachNotice(t2('تعذّر قراءة الملف المُسقَط', 'Could not read the dropped file'));
      return;
    }
    void onPickAttachments(files);
  };

  const mentionSuggestions = useMemo(() => {
    if (!mentionDraft || active?.kind === 'direct') return [];
    const query = mentionDraft.query.toLocaleLowerCase();
    return allUsers
      .filter((candidate) => {
        if (candidate.id === meId) return false;
        const username = candidate.username.toLocaleLowerCase();
        const displayName = candidate.profile?.displayName?.toLocaleLowerCase() || '';
        return !query || username.includes(query) || displayName.includes(query);
      })
      .slice(0, 6);
  }, [active?.kind, allUsers, meId, mentionDraft]);
  const mentionOpen = userCanWrite() && !!mentionDraft && mentionSuggestions.length > 0;

  const insertMention = (username: string) => {
    if (!mentionDraft) return;
    const text = composer.text;
    const insertion = `@${username} `;
    const next = text.slice(0, mentionDraft.start) + insertion + text.slice(mentionDraft.end);
    const caret = mentionDraft.start + insertion.length;
    setComposer((current) => ({ ...current, text: next }));
    setMentionDraft(null);
    setMentionActiveIndex(0);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(caret, caret);
    });
  };

  const insertCodeBlock = () => {
    const textarea = taRef.current;
    if (!textarea) return;
    const text = composer.text;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = text.slice(start, end);
    codeSelectionRef.current = { start, end };
    setCodeText(selected);
    setCodeAutoDetect(true);
    setCodeLanguage(detectCodeLanguage(selected));
    setCodeLanguageQuery('');
    setCodeBlockOpen(true);
  };

  const closeCodeBlock = () => {
    setCodeBlockOpen(false);
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const applyCodeBlock = () => {
    if (!codeText.trim()) return;
    const textarea = taRef.current;
    const range = codeSelectionRef.current;
    if (!textarea || !range) return;
    const text = composer.text;
    const codeFence = buildCodeFence(codeLanguage, codeText);
    const before = text.slice(0, range.start);
    const after = text.slice(range.end);
    const needsBeforeBreak = before.length > 0 && !before.endsWith('\n\n');
    const needsAfterBreak = after.length > 0 && !after.startsWith('\n\n');
    const insertion = `${needsBeforeBreak ? (before.endsWith('\n') ? '\n' : '\n\n') : ''}${codeFence}${needsAfterBreak ? (after.startsWith('\n') ? '\n' : '\n\n') : ''}`;
    const next = before + insertion + after;
    if (next.length > 5000) {
      setAttachNotice(t2('تجاوزت كتلة الكود حد الرسالة 5000 حرف.', 'The code block exceeds the 5000-character message limit.'));
      return;
    }
    setComposer((current) => ({ ...current, text: next }));
    setMentionDraft(null);
    setCodeBlockOpen(false);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(before.length + insertion.length, before.length + insertion.length);
    });
  };

  const insertEmojiAtCaret = (emoji: string) => {
    const textarea = taRef.current;
    const text = composer.text;
    const start = textarea?.selectionStart ?? text.length;
    const end = textarea?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    const caret = start + emoji.length;
    setComposer((current) => ({ ...current, text: next }));
    setMentionDraft(findMentionDraft(next, caret));
    setMentionActiveIndex(0);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(caret, caret);
    });
  };

  // Focus the composer when an empty channel invites the first message —
  // the textarea unmounts during recording, so focus falls back to the
  // mic/send FAB rather than dropping to <body>.
  const focusComposer = () => {
    taRef.current?.focus();
    if (!taRef.current) document.querySelector<HTMLButtonElement>('.tchat-send-fab')?.focus();
  };

  // Roving-tabindex keyboard navigation for the send-permissions menu (A2).
  const handleSettingsMenuKeyDown = (e: KeyboardEvent) => {
    const opts = Array.from(
      (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')
    );
    if (!opts.length) return;
    const idx = opts.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      opts[idx === -1 ? 0 : (idx + 1) % opts.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      opts[idx === -1 ? opts.length - 1 : (idx - 1 + opts.length) % opts.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      opts[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      opts[opts.length - 1].focus();
    } else if (e.key === 'Tab') {
      // Close the menu and let the browser continue moving focus naturally (A4).
      setSettingsOpen(false);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setSettingsOpen(false);
      settingsBtnRef.current?.focus();
    }
  };

  const toggleCanSend = async (target?: 'everyone' | 'admins') => {
    if (!activeId || !active) return;
    const newMode = target ?? (activeCanSend === 'admins' ? 'everyone' : 'admins');
    // Picking the already-active option is a no-op: close and return focus.
    if (newMode === activeCanSend) {
      setSettingsOpen(false);
      settingsBtnRef.current?.focus();
      return;
    }
    setError('');
    try {
      await updateChatChannelSettings(activeId, newMode);
      setActiveCanSend(newMode);
      setCanWrite(!viewerOnly && (newMode !== 'admins' || canManageChannel()));
      setChannels((prev) =>
        prev.map((c) => (c.id === activeId ? { ...c, canSend: newMode } : c))
      );
      setSettingsOpen(false);
      settingsBtnRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update channel settings');
    }
  };

  // ── Message action-menu dispatcher (context menu / long-press / ⋮ button)
  const handleMsgAction = async (msg: TeamChatMessage, action: 'reply' | 'react' | 'pin' | 'copy' | 'edit' | 'delete', emoji?: string) => {
    setCtxMenu(null);
    if (action === 'reply') {
      setComposer((c) => ({ ...c, replyTo: msg }));
      requestAnimationFrame(() => taRef.current?.focus());
    } else if (action === 'react' && emoji) {
      void doToggleReaction(msg.id, emoji);
    } else if (action === 'pin') {
      void togglePin(msg);
    } else if (action === 'copy' && msg.text) {
      try {
        const idea = parseIdeaText(msg.text);
        await navigator.clipboard.writeText(idea ? `${idea.title}${idea.details ? `\n\n${idea.details}` : ''}` : msg.text);
        setDeletedNotice(t2('تم نسخ النص', 'Text copied'));
        setTimeout(() => setDeletedNotice(''), 2000);
      } catch { /* clipboard unavailable */ }
    } else if (action === 'edit') {
      startEdit(msg);
    } else if (action === 'delete') {
      setDeleteMsgTarget(msg);
    }
  };

  const renderMsgHtml = (m: TeamChatMessage): string => {
    const key = `${m.id}:${m.text}:${m.editedAt ?? ''}`;
    const cached = mdCache.current.get(key);
    if (cached !== undefined) return cached;
    const html = renderTeamMarkdown(m.text);
    mdCache.current.set(key, html);
    return html;
  };

  const renderedMessages = useMemo(() => {
    const openCtx = (m: TeamChatMessage, el: HTMLElement, x?: number, _y?: number) => {
      const r = el.getBoundingClientRect();
      setCtxMenu({
        msgId: m.id,
        rect: { top: r.top, bottom: r.bottom, left: x ?? r.left, right: x ?? r.right },
      });
    };
    const filtered = ideaFilter === 'all'
      ? messages
      : messages.filter((m) => {
          const idea = parseIdeaText(m.text);
          if (!idea) return false;
          const replyCount = ideaReplies(messages, m.id).length;
          return deriveChatIdeaStatus(m.id, ideaStates, replyCount) === ideaFilter;
        });
    return filtered.map((m, i) => {
      const isMine = m.userId === meId;
      const prev = messages[i - 1];
      const isGrouped = prev ? shouldGroup(prev.createdAt, m.createdAt, 600_000, prev.userId === m.userId) : false;
      const dayKey = daySeparatorKey(m.createdAt);
      const prevDayKey = prev ? daySeparatorKey(prev.createdAt) : undefined;
      const showDaySep = !prev || dayKey !== prevDayKey;
      const showNewDivider = !!newDividerId && m.id === newDividerId;
      const reply = m.replyTo ? messages.find((x) => x.id === m.replyTo) : undefined;
      const author = active?.members.find((x) => x.userId === m.userId);
      const isEditing = editingMsgId === m.id;
      const bodyHtml = m.text ? renderMsgHtml(m) : '';
      const idea = parseIdeaText(m.text);
      const ideaReplyCount = idea ? ideaReplies(messages, m.id).length : 0;
      const ideaStatus = idea ? deriveChatIdeaStatus(m.id, ideaStates, ideaReplyCount) : 'open';

      return (
        <Fragment key={m.id}>
          {showDaySep && (
            <div class="tchat-day-sep"><span>{formatDayLabelLocalized(dayKey, lang)}</span></div>
          )}
          {showNewDivider && (
            <div class="tchat-new-divider" role="separator" aria-label={t2('رسائل جديدة', 'New messages')}>
              <span>{t2('رسائل جديدة', 'New messages')}</span>
            </div>
          )}
          <div
            id={`msg-${m.id}`}
            class={`tchat-msg ${isMine ? 'mine' : ''}${isGrouped ? ' grouped' : ''}`}
            onContextMenu={(e: MouseEvent) => {
              if (isEditing) return;
              e.preventDefault();
              openCtx(m, e.currentTarget as HTMLElement, e.clientX, e.clientY);
            }}
            onDblClick={() => { if (userCanWrite() && !isEditing) void doToggleReaction(m.id, '👍'); }}
            onTouchStart={(e: TouchEvent) => {
              if (isEditing) return;
              const el = e.currentTarget as HTMLElement;
              const touch = e.touches[0];
              lpTimer.current = window.setTimeout(() => {
                lpTimer.current = null;
                openCtx(m, el, touch?.clientX, touch?.clientY);
              }, 500);
            }}
            onTouchEnd={() => { if (lpTimer.current) { clearTimeout(lpTimer.current); lpTimer.current = null; } }}
            onTouchMove={() => { if (lpTimer.current) { clearTimeout(lpTimer.current); lpTimer.current = null; } }}
            onTouchCancel={() => { if (lpTimer.current) { clearTimeout(lpTimer.current); lpTimer.current = null; } }}
          >
          {!isGrouped && !isMine && (
            <div class="tchat-msg-avatar">
              <Avatar name={m.username} avatar={avatarUrl(m.userId, author?.avatarExt)} size={32} decorative={true} />
            </div>
          )}
          <div class="tchat-msg-bubble">
            {!isGrouped && !isMine && (
              <div class="tchat-msg-author">{m.username}</div>
            )}
            {reply ? (
              <button
                type="button"
                class="tchat-msg-reply tchat-msg-reply-link"
                aria-label={t2(`انتقل إلى رسالة ${reply.username}`, `Jump to ${reply.username}'s message`)}
                onClick={(e: MouseEvent) => {
                  e.stopPropagation();
                  jumpToMessage(reply.id);
                }}
                onContextMenu={(e: MouseEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onDblClick={(e: MouseEvent) => e.stopPropagation()}
                onTouchStart={(e: TouchEvent) => e.stopPropagation()}
              >
                <span class="tchat-msg-reply-from">{reply.username}</span> {(reply.text || '').slice(0, 60) || '📎'}
              </button>
            ) : m.replyTo ? (
              <div class="tchat-msg-reply tchat-msg-reply-deleted">
                <span class="tchat-msg-reply-from">{t2('رد', 'Reply')}</span> {t2('الرسالة الأصلية غير ظاهرة في هذه الصفحة', 'Original message is not loaded in this view')}
              </div>
            ) : null}
            {isEditing ? (
              <div class="tchat-edit-box">
                <textarea
                  class="tchat-edit-textarea"
                  aria-label={t2('تحرير الرسالة', 'Edit message')}
                  value={editText}
                  onInput={(e: Event) => setEditText((e.target as HTMLTextAreaElement).value)}
                  onKeyDown={(e: KeyboardEvent) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void doEdit();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelEdit();
                    }
                  }}
                />
                <div class="tchat-edit-actions">
                  <button class="btn-ghost sm" onClick={cancelEdit}>{t('common.cancel')}</button>
                  <button class="btn-primary sm" onClick={() => void doEdit()} disabled={!editText.trim() || editText.trim() === m.text}>{t('common.save')}</button>
                </div>
              </div>
            ) : (
              idea ? (
                <div class="tchat-idea-card" dir="auto" lang={ar ? 'ar' : 'en'} role="article" aria-label={t2(`فكرة: ${idea.title}`, `Idea: ${idea.title}`)}>
                  <div class="tchat-idea-card-head">
                    <span class="tchat-idea-label"><Lightbulb width={13} height={13} /> {t2('فكرة', 'Idea')}</span>
                    <select
                      class={`tchat-idea-status tchat-idea-status-${ideaStatus}`}
                      aria-label={t2('حالة الفكرة', 'Idea status')}
                      value={ideaStatus}
                      disabled={!userCanWrite()}
                      onClick={(e: MouseEvent) => e.stopPropagation()}
                      onChange={(e: Event) => {
                        e.stopPropagation();
                        setIdeaStatus(m.id, (e.target as HTMLSelectElement).value as ChatIdeaStatus);
                      }}
                    >
                      <option value="open">{ideaStatusLabel('open', ar)}</option>
                      <option value="discussing">{ideaStatusLabel('discussing', ar)}</option>
                      <option value="accepted">{ideaStatusLabel('accepted', ar)}</option>
                      <option value="rejected">{ideaStatusLabel('rejected', ar)}</option>
                    </select>
                    <span class="tchat-idea-votes">
                      <ThumbsUp width={12} height={12} />
                      {(m.reactions?.['👍'] || []).length}
                    </span>
                  </div>
                  <strong class="tchat-idea-title" dir="auto" lang={ar ? 'ar' : 'en'}>{idea.title}</strong>
                  {idea.details && <div class="tchat-idea-details" dir="auto" lang={ar ? 'ar' : 'en'}>{idea.details}</div>}
                  <div class="tchat-idea-actions">
                    <button
                      type="button"
                      class={`tchat-idea-vote${(m.reactions?.['👍'] || []).includes(meId) ? ' active' : ''}`}
                      aria-pressed={(m.reactions?.['👍'] || []).includes(meId)}
                      onClick={(e: MouseEvent) => { e.stopPropagation(); void doToggleReaction(m.id, '👍'); }}
                      disabled={!userCanWrite()}
                    >
                      <ThumbsUp width={14} height={14} />
                      {(m.reactions?.['👍'] || []).includes(meId)
                        ? t2('تم التصويت', 'Voted')
                        : t2('صوّت', 'Vote')}
                    </button>
                    <button
                      type="button"
                      class="tchat-idea-thread"
                      onClick={(e: MouseEvent) => {
                        e.stopPropagation();
                        ideaThreadRestoreRef.current = e.currentTarget as HTMLElement;
                        setIdeaStatus(m.id, 'discussing');
                        setIdeaThreadId(m.id);
                      }}
                    >
                      <MessageSquareReply width={14} height={14} />
                      {t2('مناقشة', 'Discuss')}
                      {ideaReplies(messages, m.id).length > 0 && (
                        <span>{ideaReplies(messages, m.id).length}</span>
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                m.text && (
                  <div
                    class="tchat-msg-text md"
                    dangerouslySetInnerHTML={{ __html: bodyHtml }}
                  />
                )
              )
            )}
            {m.attachments && m.attachments.length > 0 && (
              <MessageAttachments message={m} onOpenLightbox={(imgs, i) => setLightbox({ images: imgs, index: i })} />
            )}
            {userCanWrite() && !isEditing && (
              <QuickReactions onPick={(emoji) => void doToggleReaction(m.id, emoji)} />
            )}
            <MessageReactions
              reactions={m.reactions}
              meId={meId}
              onToggle={(emoji) => void doToggleReaction(m.id, emoji)}
              onPicker={() => setEmojiPickerFor((cur) => (cur === m.id ? null : m.id))}
            />
            {emojiPickerFor === m.id && (
              <EmojiPicker
                onSelect={(emoji) => {
                  setEmojiPickerFor(null);
                  void doToggleReaction(m.id, emoji);
                }}
                onClose={() => setEmojiPickerFor(null)}
              />
            )}
            <div class="tchat-msg-meta">
              {m.editedAt && <span class="tchat-msg-edited" title={t2(`عُدّلت ${new Date(m.editedAt).toLocaleString(lang === 'ar' ? 'ar' : undefined)}`, `Edited ${new Date(m.editedAt).toLocaleString()}`)}>{t2('عُدّلت', 'edited')}</span>}
              <span class="tchat-msg-time">{fmtTime(m.createdAt)}</span>
              {isMine && <MessageStatus status={m.status} />}
            </div>
          </div>
          <div class="tchat-msg-side">
            {userCanWrite() && !isEditing && (
              <button
                class="tchat-msg-action"
                onClick={(e: MouseEvent) => {
                  const el = document.getElementById(`msg-${m.id}`) || (e.currentTarget as HTMLElement);
                  openCtx(m, el);
                }}
                aria-label={t2('خيارات الرسالة', 'Message options')}
                title={t2('خيارات الرسالة', 'Message options')}
              >
                <MoreVertical width={14} height={14} />
              </button>
            )}
          </div>
        </div>
        </Fragment>
      );
    });
  }, [messages, meId, active, viewerOnly, activeCanSend, canWrite, editingMsgId, editText, emojiPickerFor, newDividerId, lang, ar, ideaStates, ideaFilter, user?.role]);

  const pinned = useMemo(() => messages.filter((m) => m.pinned), [messages]);
  const railOffCanvas = isTablet && ((isPhone && !railOpen) || effectiveRailCollapsed);
  const normalizedChannelFilter = channelFilter.trim().toLocaleLowerCase();
  const visibleChannels = normalizedChannelFilter
    ? channels.filter((channel) => (
      [channelLabel(channel, { id: meId }), channelSub(channel, { id: meId }), channel.id]
        .some((value) => value.toLocaleLowerCase().includes(normalizedChannelFilter))
    ))
    : channels;

  // ── render
  if (loading) {
    return (
      <div class="view">
        <div style="display:flex;align-items:center;justify-content:center;height:60vh;gap:8px" role="status" aria-live="polite">
          <Loader2 width={20} height={20} class="icon spin" />
          <span class="dim">Loading channels…</span>
        </div>
      </div>
    );
  }

  return (
    <div class="view chat-view">
      <div class={`tchat-backdrop${railOpen ? ' open' : ''}`} aria-hidden="true" onClick={closeRail} />
      <div
        id="tchat-rail"
        ref={railRef}
        class={`tchat-rail${railOpen ? ' open' : ''}${effectiveRailCollapsed ? ' collapsed' : ''}`}
        inert={railOffCanvas}
        aria-hidden={railOffCanvas ? 'true' : undefined}
        role={railOpen && isPhone ? 'dialog' : undefined}
        aria-modal={railOpen && isPhone ? 'true' : undefined}
        aria-label={railOpen && isPhone ? t2('قنوات المحادثة', 'Chat channels') : undefined}
      >
        <nav class="tchat-rail-nav" aria-label={t2('القنوات', 'Channels')}>
        <div class="tchat-rail-head">
          <span class="tchat-rail-title">
            <MessageCircle width={16} height={16} class="icon" />
            {t2('محادثة الفريق', 'Team Chat')}
          </span>
          <div style="display:flex;align-items:center;gap:8px">
            <span
              class={`tchat-conn-dot tchat-conn-${sock.status}`}
              role="status"
              aria-live="polite"
              title={connectionLabel}
            >
              <span class="sr-only">{connectionLabel}</span>
            </span>
            <button
              class="btn btn-icon btn-sm"
              onClick={toggleSound}
              aria-pressed={soundOn}
              title={soundLabel}
              aria-label={soundLabel}
            >
              {soundOn ? <Volume2 width={14} height={14} /> : <VolumeX width={14} height={14} />}
            </button>
            <button
              class="btn btn-icon btn-sm tchat-collapse-btn"
              onClick={toggleRailCollapsed}
              aria-expanded={!effectiveRailCollapsed}
              aria-controls="tchat-channel-list"
              title={railCollapseLabel}
              aria-label={railCollapseLabel}
            >
              {effectiveRailCollapsed ? <ChevronRight width={14} height={14} /> : <ChevronLeft width={14} height={14} />}
            </button>
            <button
              class="btn btn-icon btn-sm"
              ref={globalSearchBtnRef}
              onClick={toggleGlobalSearch}
              aria-expanded={globalOpen}
              aria-controls={globalOpen ? 'tchat-global-search' : undefined}
              title={t2('البحث في كل القنوات', 'Search all channels')}
              aria-label={t2('البحث في كل القنوات', 'Search all channels')}
            >
              <Search width={14} height={14} />
            </button>
            <span class="tchat-online">{t('misc.online', { n: presence.size })}</span>
            {presence.size > 0 && (
              <span class="tchat-presence-avatars">
                {Array.from(presence.values()).slice(0, 5).map((p) => (
                  <button
                    key={p.id}
                    class="tchat-presence-avatar"
                    aria-label={t2(`عرض ملف ${p.displayName || p.username}`, `View ${p.displayName || p.username}'s profile`)}
                    onClick={() => setLocation(`/user/${p.id}`)}
                  >
                    <Avatar name={p.displayName || p.username} avatar={avatarUrl(p.id, p.avatarExt)} size={22} title={p.displayName || p.username} />
                  </button>
                ))}
                {presence.size > 5 && <span class="tchat-members-all" title={t('misc.moreOnline', { n: presence.size - 5 })} aria-label={t('misc.moreOnline', { n: presence.size - 5 })}>+{presence.size - 5}</span>}
              </span>
            )}
          </div>
        </div>
        {globalOpen && (
          <div class="tchat-global-search" id="tchat-global-search">
            <input
              ref={searchBoxRef}
              class="input"
              maxLength={200}
              placeholder={t2('ابحث في كل القنوات…', 'Search all channels…')}
              aria-label={t2('البحث في كل القنوات', 'Search all channels')}
              value={globalQ}
              onInput={(e: Event) => {
                const v = (e.target as HTMLInputElement).value;
                setGlobalQ(v);
                doGlobalSearch(v);
              }}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.key === 'Escape') {
                  closeGlobalSearch();
                  globalSearchBtnRef.current?.focus();
                }
              }}
            />
            <div role="status" aria-live="polite">
              {globalLoading && <div class="tchat-global-status"><Loader2 width={12} height={12} class="icon spin" /> {t2('جارٍ البحث…', 'Searching…')}</div>}
              {!globalLoading && globalQ.trim().length === 1 && (
                <div class="tchat-global-empty">{t2('أدخل حرفين على الأقل.', 'Enter at least 2 characters.')}</div>
              )}
            </div>
            {!globalLoading && globalError && (
              <div class="tchat-global-error" role="alert">{t2('تعذر البحث. حاول مجددًا.', 'Search failed. Try again.')}</div>
            )}
            {globalResults !== null && !globalLoading && (
              <div class="tchat-global-results">
                <div class="tchat-global-type-filter" role="toolbar" aria-label={t2('تصفية نتائج البحث', 'Filter search results')}>
                  {(['all', 'idea', 'reply', 'attachment'] as const).map((kind) => (
                    <button
                      type="button"
                      key={kind}
                      class={globalSearchType === kind ? 'active' : ''}
                      aria-pressed={globalSearchType === kind}
                      onClick={() => setGlobalSearchType(kind)}
                    >
                      {kind === 'all' ? t2('الكل', 'All') : kind === 'idea' ? t2('أفكار', 'Ideas') : kind === 'reply' ? t2('ردود', 'Replies') : t2('مرفقات', 'Attachments')}
                    </button>
                  ))}
                </div>
                {(() => {
                  const filteredResults = globalResults.map((gr) => ({
                    ...gr,
                    messages: gr.messages.filter((m) => {
                      if (globalSearchType === 'idea') return parseIdeaText(m.text) !== null;
                      if (globalSearchType === 'reply') return !!m.replyTo;
                      if (globalSearchType === 'attachment') return !!m.attachments?.length;
                      return true;
                    }),
                  })).filter((gr) => gr.messages.length > 0);
                  if (filteredResults.length === 0) return <div class="tchat-global-empty">{t2('لا نتائج مطابقة للتصفية.', 'No matches for this filter.')}</div>;
                  return filteredResults.map((gr) => {
                  const kindIcon = gr.channelKind === 'project' ? <FolderOpen width={13} height={13} /> :
                    gr.channelKind === 'direct' ? <UserIcon width={13} height={13} /> :
                    <Hash width={13} height={13} />;
                  return (
                    <div key={gr.channelId} class="tchat-global-channel">
                      <div class="tchat-global-channel-header">
                        <span class="tchat-global-channel-icon">{kindIcon}</span>
                        <span class="tchat-global-channel-name">{gr.channelName}</span>
                        <span class="tchat-global-channel-count">{gr.messages.length}</span>
                      </div>
                      {gr.messages.map((m) => (
                        <div
                          key={m.id}
                          class="tchat-global-hit"
                          role="button"
                          tabIndex={0}
                          aria-label={t2(`افتح رسالة من ${m.username} في ${gr.channelName}`, `Open message from ${m.username} in ${gr.channelName}`)}
                          onClick={() => {
                            setGlobalOpen(false);
                            setGlobalQ('');
                            setGlobalResults(null);
                            requestMessageJump(gr.channelId, m.id);
                          }}
                          onKeyDown={(e: KeyboardEvent) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setGlobalOpen(false);
                              setGlobalQ('');
                              setGlobalResults(null);
                              requestMessageJump(gr.channelId, m.id);
                            }
                          }}
                        >
                          <span class="tchat-global-hit-author">{m.username}</span>
                          <span
                            class="tchat-global-hit-text"
                            dangerouslySetInnerHTML={{ __html: snippetHtml(m.text, globalQ) }}
                          />
                        </div>
                      ))}
                    </div>
                  );
                  });
                })()}
              </div>
            )}
          </div>
        )}
        {user?.role !== 'viewer' && (
          <div class="tchat-rail-actions">
            <button class="btn btn-sm" onClick={() => setCreateOpen(true)} title={t2('قناة جديدة', 'New channel')}>
              <Plus width={14} height={14} /> {t2('قناة', 'Channel')}
            </button>
            <button class="btn btn-sm" onClick={() => setDirectOpen(true)} title={t2('رسالة مباشرة جديدة', 'New direct message')}>
              <UserIcon width={14} height={14} /> {t2('مباشر', 'Direct')}
            </button>
          </div>
        )}
        {channels.length > 1 && (
          <div class="tchat-channel-filter">
            <Search width={14} height={14} aria-hidden="true" />
            <input
              type="search"
              maxLength={100}
              aria-label={t2('تصفية القنوات', 'Filter channels')}
              placeholder={t2('تصفية القنوات…', 'Filter channels…')}
              value={channelFilter}
              onInput={(e: Event) => setChannelFilter((e.target as HTMLInputElement).value)}
            />
            {channelFilter && (
              <button
                type="button"
                class="tchat-channel-filter-clear"
                aria-label={t2('مسح التصفية', 'Clear channel filter')}
                onClick={() => setChannelFilter('')}
              >
                <X width={14} height={14} />
              </button>
            )}
          </div>
        )}
        <div class="tchat-channel-list" id="tchat-channel-list" aria-label={t2('قائمة القنوات', 'Channel list')}>
          {visibleChannels.length === 0 && (
            <div class="tchat-channel-empty" role="status">{t2('لا توجد قنوات مطابقة.', 'No matching channels.')}</div>
          )}
          {visibleChannels.map((c) => {
            const isActive = c.id === activeId;
            const onlineNow = c.kind === 'direct' && c.members.some((m) => m.userId !== meId && presence.has(m.userId));
            const label = channelLabel(c, { id: meId });
            const other = c.kind === 'direct' ? c.members.find((m) => m.userId !== meId) : undefined;
            const draft = lastMsgDraft.current.get(c.id);
            const preview = draft && c.lastMessageAt && draft.at >= new Date(c.lastMessageAt).getTime() - 1500
              ? draft.text
              : msgPreview({ text: c.lastMessage?.text, attachments: lastMessageAttachments(c) }, t2('📎 مرفق', '📎 Attachment'))
                || (c.kind === 'project' ? t2('قناة مشروع', 'Project channel') : c.kind === 'direct' ? channelSub(c, { id: meId }) : t2('قناة للفريق', 'Team channel'));
            return (
              <div
                key={c.id}
                class={`tchat-channel-item${isActive ? ' active' : ''}${c.unread ? ' unread' : ''}`}
              >
                <div
                  class={`tchat-channel-row${isActive ? ' active' : ''}${c.unread ? ' unread' : ''}`}
                  onClick={() => switchChannel(c.id)}
                  role="button"
                  tabIndex={0}
                  aria-current={isActive ? 'page' : undefined}
                  onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchChannel(c.id); } }}
                >
                  <span class={`tchat-channel-avatar${onlineNow ? ' online' : ''}`}>
                    {other
                      ? <Avatar name={other.displayName || other.username} avatar={avatarUrl(other.userId, other.avatarExt)} size={40} decorative={true} />
                      : c.kind === 'project'
                        ? <ProjectChannelLogo project={projectBySlug.get(c.projectSlug || '')} slug={c.projectSlug || ''} size={40} />
                        : <span class="tchat-channel-avatar-glyph">{channelGlyph(c)}</span>}
                    <span class="tchat-online-dot" aria-hidden="true" />
                  </span>
                  <span class="tchat-channel-meta">
                    <span class="tchat-channel-top">
                      <span class="tchat-channel-name">{label}</span>
                      {c.lastMessageAt && <span class="tchat-channel-time">{fmtTime(c.lastMessageAt)}</span>}
                    </span>
                    <span class="tchat-channel-bottom">
                      <span class={`tchat-channel-preview${c.unread ? ' unread' : ''}`}>{preview}</span>
                      {c.unread ? (
                        <span class="tchat-unread-badge">
                          <span aria-hidden="true">{c.unread > 99 ? '99+' : c.unread}</span>
                          <span class="sr-only">{c.unread === 1
                            ? t2('رسالة واحدة غير مقروءة', '1 unread message')
                            : t2(`${c.unread} رسائل غير مقروءة`, `${c.unread} unread messages`)}</span>
                        </span>
                      ) : null}
                    </span>
                  </span>
                </div>
                {canDelete(c) && (
                  <button
                    class="tchat-delete-btn"
                    title={t2(`حذف ${label}`, `Delete ${label}`)}
                    aria-label={t2(`حذف ${label}`, `Delete ${label}`)}
                    onClick={(e: Event) => { e.stopPropagation(); setDeleteTarget(c); }}
                  >
                    <X width={12} height={12} />
                  </button>
                )}
              </div>
            );
          })}
          {!channels.length && (
            <div class="tchat-empty-rail">{t2('لا محادثات بعد. أنشئ قناة للبدء.', 'No conversations yet. Create a channel to get started.')}</div>
          )}
        </div>
        </nav>
      </div>

      <div
        class="tchat-main"
        inert={railOpen && isPhone}
        onDragEnter={onPaneDragEnter}
        onDragOver={onPaneDragOver}
        onDragLeave={onPaneDragLeave}
        onDrop={onPaneDrop}
      >
        {dropActive && (
          <div class="tchat-drop-overlay" aria-hidden="true">
            <div class="tchat-drop-card">
              <UploadCloud width={30} height={30} class="icon" />
              <strong>{t2('أفلت الملفات للإرفاق', 'Drop files to attach')}</strong>
              <span>{t2(`حتى ${MAX_MESSAGE_ATTACHMENTS} ملفات · ${MAX_ATTACHMENT_MB} م.ب لكل ملف`, `Up to ${MAX_MESSAGE_ATTACHMENTS} files · ${MAX_ATTACHMENT_MB} MB each`)}</span>
            </div>
          </div>
        )}
        {active ? (
          <>
            <div class="tchat-head">
              <div style="display:flex;align-items:center;gap:10px;min-width:0">
                {(isPhone || effectiveRailCollapsed) && (
                  <button
                    ref={burgerRef}
                    class="tchat-burger"
                    onClick={openRail}
                    aria-expanded={isPhone ? railOpen : !effectiveRailCollapsed}
                    aria-controls="tchat-rail"
                    title={t2('إظهار/إخفاء قائمة القنوات', 'Toggle channel list')}
                    aria-label={t2('إظهار/إخفاء قائمة القنوات', 'Toggle channel list')}
                  >
                    <Menu width={16} height={16} />
                  </button>
                )}
                {active.kind === 'direct' ? (() => {
                  const other = active.members.find((m) => m.userId !== meId);
                  return (
                    <span class="tchat-head-avatar">
                      <Avatar
                        name={other ? (other.displayName || other.username) : channelLabel(active, { id: meId })}
                        avatar={other ? avatarUrl(other.userId, other.avatarExt) : null}
                        size={36}
                        decorative={true}
                      />
                      <span class={`tchat-head-status-dot${other && presence.has(other.userId) ? ' on' : ''}`} aria-hidden="true" />
                    </span>
                  );
                })() : (
                  active.kind === 'project'
                    ? <ProjectChannelLogo project={projectBySlug.get(active.projectSlug || '')} slug={active.projectSlug || ''} size={36} />
                    : <span class="tchat-channel-icon">{channelGlyph(active)}</span>
                )}
                <div style="min-width:0">
                  <div class="tchat-head-title">{channelLabel(active, { id: meId })}</div>
                  <div class="tchat-head-sub">
                    {active.kind === 'direct'
                      ? (() => {
                          const other = active.members.find((m) => m.userId !== meId);
                          if (typing.length) return <span class="tchat-head-typing">{fmtTyping(typing.map((u) => u.username), ar)}</span>;
                          return other && presence.has(other.userId) ? t2('متصل الآن', 'online') : t2('رسالة مباشرة', 'Direct message');
                        })()
                      : active.kind === 'project' ? t2('قناة مشروع', 'Project channel') : t2('قناة الفريق', 'Team channel')}
                    {!userCanWrite() && (
                      <span class="tchat-readonly-badge">
                        {viewerOnly
                          ? t2('قراءة فقط', 'Read only')
                          : t2('الإرسال للمدراء فقط', 'Admins only')}
                      </span>
                    )}
                    <span class="tchat-head-connection" role="status" aria-live="polite" title={connectionLabel}>
                      <span class={`tchat-conn-dot tchat-conn-${sock.status}`} aria-hidden="true" />
                      {connectionLabel}
                    </span>
                  </div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:8px">
                <div class="tchat-member-avatars">
                  {active.members.slice(0, 4).map((m) => (
                    <button
                      key={m.userId}
                      class="tchat-presence-avatar"
                      aria-label={t2(`عرض ملف ${m.displayName || m.username}`, `View ${m.displayName || m.username}'s profile`)}
                      onClick={() => setLocation(`/user/${m.userId}`)}
                    >
                      <Avatar name={m.displayName || m.username} avatar={avatarUrl(m.userId, m.avatarExt)} size={22} title={m.displayName || m.username} />
                    </button>
                  ))}
                  {(!active.members.length || active.kind === 'channel') && (
                    <span class="tchat-members-all" title={t2('كل الأعضاء', 'All members')} aria-label={t2('كل أعضاء القناة', 'All channel members')}>
                      <UsersIcon width={14} height={14} />
                    </span>
                  )}
                </div>
                <button class="btn btn-sm tchat-search-toggle" ref={channelSearchBtnRef} onClick={() => {
                  setSearchedQuery('');
                  setSearchResults((prev) => (prev === null ? [] : null));
                }} aria-expanded={searchResults !== null} aria-controls={searchResults !== null ? 'tchat-channel-search' : undefined} title={t2('بحث', 'Search')} aria-label={t2('البحث في رسائل هذه القناة', 'Search messages in this channel')}>
                  <Search width={14} height={14} /> {t2('بحث', 'Search')}
                </button>
                <button
                  type="button"
                  class="btn btn-icon btn-sm tchat-guide-trigger"
                  ref={guideBtnRef}
                  onClick={() => setGuideOpen(true)}
                  aria-haspopup="dialog"
                  aria-label={t2('دليل استخدام المحادثة', 'Team Chat guide')}
                  title={t2('دليل استخدام المحادثة', 'Team Chat guide')}
                >
                  <BookOpen width={15} height={15} />
                </button>
                {active.kind === 'channel' && canManageChannel() && (
                  <div class="tchat-settings-wrap" ref={settingsWrapRef}>
                    <button
                      ref={settingsBtnRef}
                      class="btn btn-icon tchat-settings-btn"
                      onClick={() => setSettingsOpen((o) => !o)}
                      onKeyDown={(e: KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
                          e.preventDefault();
                          if (!settingsOpen) {
                            settingsOpenByKeyRef.current = true;
                            setSettingsOpen(true);
                          }
                        }
                      }}
                      aria-haspopup="menu"
                      aria-expanded={settingsOpen}
                      aria-controls={settingsOpen ? 'tchat-settings-menu' : undefined}
                      title={t2('إعدادات القناة', 'Channel settings')}
                      aria-label={t2('إعدادات القناة', 'Channel settings')}
                    >
                      <Settings width={14} height={14} />
                    </button>
                    {settingsOpen && (
                      <div
                        id="tchat-settings-menu"
                        class="tchat-settings-popover"
                        role="menu"
                        aria-label={t2('صلاحيات الإرسال في القناة', 'Channel send permissions')}
                        onKeyDown={handleSettingsMenuKeyDown}
                      >
                        <div class="tchat-settings-title">{t2('من يستطيع الإرسال', 'Who can send')}</div>
                        <button
                          ref={firstOptionRef}
                          class={`tchat-settings-option${activeCanSend === 'everyone' ? ' active' : ''}`}
                          role="menuitemradio"
                          aria-checked={activeCanSend === 'everyone'}
                          onClick={() => void toggleCanSend('everyone')}
                        >
                          <Check width={13} height={13} style={activeCanSend === 'everyone' ? '' : 'visibility:hidden'} />
                          <span>
                            <span class="tchat-settings-option-name">{t2('الجميع يستطيع الإرسال', 'Everyone can send')}</span>
                            <span class="tchat-settings-option-sub">{t2('كل أعضاء القناة يمكنهم النشر', 'All channel members may post')}</span>
                          </span>
                        </button>
                        <button
                          class={`tchat-settings-option${activeCanSend === 'admins' ? ' active' : ''}`}
                          role="menuitemradio"
                          aria-checked={activeCanSend === 'admins'}
                          onClick={() => void toggleCanSend('admins')}
                        >
                          <Check width={13} height={13} style={activeCanSend === 'admins' ? '' : 'visibility:hidden'} />
                          <span>
                            <span class="tchat-settings-option-name">{t2('المدراء فقط يرسلون', 'Only admins can send')}</span>
                            <span class="tchat-settings-option-sub">{t2('المحررون والعارضون قراءة فقط', 'Editors and viewers read only')}</span>
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

             {/* pinned banner */}
             {pinned.length > 0 && (
               <PinnedMessageHeader 
                 message={pinned[0]} 
                 onJump={() => jumpToMessage(pinned[0].id)} 
               />
             )}


            {/* search box */}
            {searchResults !== null && (
              <div class="tchat-searchbox" id="tchat-channel-search">
                <div class="tchat-search-controls">
                  <input
                    class="input"
                    placeholder={t2('ابحث في هذه القناة…', 'Search this channel…')}
                    aria-label={t2('البحث في الرسائل', 'Search messages')}
                    value={searchQ}
                    onInput={(e: Event) => setSearchQ((e.target as HTMLInputElement).value)}
                    onKeyDown={(e: KeyboardEvent) => {
                      if (e.key === 'Enter') void doSearch();
                      else if (e.key === 'Escape') {
                        setSearchResults(null);
                        setSearchQ('');
                        setSearchedQuery('');
                        channelSearchBtnRef.current?.focus();
                      }
                    }}
                  />
                  <button class="btn btn-sm" type="button" onClick={() => void doSearch()} disabled={!searchQ.trim()}>
                    <Search width={14} height={14} />
                    {t2('بحث', 'Search')}
                  </button>
                  <button
                    class="btn btn-icon btn-sm"
                    type="button"
                    aria-label={t2('إغلاق البحث', 'Close search')}
                    title={t2('إغلاق البحث', 'Close search')}
                    onClick={() => {
                      setSearchResults(null);
                      setSearchQ('');
                      setSearchedQuery('');
                      channelSearchBtnRef.current?.focus();
                    }}
                  >
                    <X width={14} height={14} />
                  </button>
                </div>
                {searchResults.length > 0 && searchQ.trim() === searchedQuery && (
                   <div class="tchat-search-results">
                     {searchResults.map((m) => (
                       <div
                         class="tchat-search-result"
                         key={m.id}
                         role="button"
                         tabIndex={0}
                         aria-label={t2(`انتقل إلى الرسالة من ${m.username}: ${m.text.slice(0, 140)}${m.text.length > 140 ? '…' : ''}`, `Jump to message from ${m.username}: ${m.text.slice(0, 140)}${m.text.length > 140 ? '…' : ''}`)}
                         onClick={() => requestMessageJump(activeId!, m.id)}
                         onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); requestMessageJump(activeId!, m.id); } }}
                       >
                         <span class="dim">{m.username}</span>
                         <span class="tchat-search-hit-text" dangerouslySetInnerHTML={{ __html: snippetHtml(m.text, searchQ) }} />
                       </div>
                     ))}
                   </div>
                )}
                <div class="tchat-search-hint" role="status" aria-live="polite">
                  {!searchQ.trim()
                    ? t2('اكتب كلمة للبحث في هذه المحادثة.', 'Type a keyword to search this conversation.')
                    : searchQ.trim() !== searchedQuery
                      ? t2('اضغط بحث أو Enter لعرض النتائج.', 'Select Search or press Enter to see results.')
                      : searchResults.length === 0
                        ? t2('لا نتائج مطابقة.', 'No matches found.')
                        : ''}
                </div>
              </div>
            )}

             {messages.some((message) => parseIdeaText(message.text) !== null) && (
               <div class="tchat-idea-filter" role="toolbar" aria-label={t2('تصفية الأفكار', 'Filter ideas')}>
                 {(['all', 'open', 'discussing', 'accepted', 'rejected'] as const).map((status) => (
                   <button
                     key={status}
                     type="button"
                     class={ideaFilter === status ? 'active' : ''}
                     aria-pressed={ideaFilter === status}
                     onClick={() => setIdeaFilter(status)}
                   >
                     {status === 'all'
                       ? t2('الكل', 'All')
                       : ideaStatusLabel(status, ar)}
                   </button>
                 ))}
               </div>
             )}
             <div
               class="tchat-messages"
               ref={listRef}
               role="log"
               aria-live="polite"
               aria-relevant="additions"
               aria-busy={loadingEarly}
               aria-label={t2('الرسائل', 'Messages')}
               tabIndex={-1}
               onClick={(e: MouseEvent) => {
                 const target = e.target as HTMLElement;
                 const action = target.closest<HTMLElement>('.tchat-code-action');
                 if (!action) return;
                 e.preventDefault();
                 e.stopPropagation();
                 const shell = action.closest<HTMLElement>('.tchat-code-shell');
                 if (!shell) return;
                 if (action.classList.contains('tchat-code-copy')) {
                   const code = shell.querySelector<HTMLElement>('pre code');
                   if (!code) return;
                   void navigator.clipboard.writeText(code.textContent || '').then(() => {
                     const original = action.textContent;
                     action.textContent = ar ? 'تم النسخ' : 'Copied';
                     setDeletedNotice(ar ? 'تم نسخ الكود' : 'Code copied');
                     window.setTimeout(() => {
                       action.textContent = original;
                     }, 1600);
                   }).catch(() => {
                     setDeletedNotice(ar ? 'تعذر نسخ الكود' : 'Could not copy code');
                   });
                 } else if (action.classList.contains('tchat-code-collapse')) {
                   const expanded = action.getAttribute('aria-expanded') !== 'false';
                   action.setAttribute('aria-expanded', expanded ? 'false' : 'true');
                   action.textContent = expanded
                     ? (ar ? 'فتح' : 'Expand')
                     : (ar ? 'طي' : 'Collapse');
                   shell.classList.toggle('collapsed', expanded);
                 }
               }}
             >
               {noMore && messages.length > 0 && (
                 <div class="tchat-history-start">{t2('بداية المحادثة', 'Beginning of conversation')}</div>
               )}
               {!noMore && messages.length > 0 && (
                 <button
                   class="tchat-load-earlier"
                   onClick={() => void loadEarlier()}
                   disabled={loadingEarly}
                   aria-label={t2('تحميل الرسائل الأقدم', 'Load earlier messages')}
                 >
                   {loadingEarly ? (
                     <><Loader2 width={12} height={12} class="icon spin" /> {t2('جارٍ تحميل الأقدم…', 'Loading earlier…')}</>
                   ) : (
                     t2('تحميل الأقدم', 'Load earlier')
                   )}
                 </button>
               )}
               {renderedMessages}
               {!messages.length && (
                 <div class="tchat-empty-msg">
                   <span class="tchat-empty-icon-wrap" aria-hidden="true"><MessageCircle width={26} height={26} class="icon" /></span>
                   <strong>
                     {active?.kind === 'direct'
                       ? t2(`محادثة مع ${otherDirectName(active)}`, `Conversation with ${otherDirectName(active)}`)
                       : active?.kind === 'project'
                         ? t2('قناة مساحة العمل', 'Workspace channel')
                         : t2(`# ${active?.name || ''}`, `# ${active?.name || ''}`)}
                   </strong>
                   <span>
                     {active?.kind === 'direct'
                       ? t2('لا رسائل بعد — ابدأ بإلقاء التحية.', 'No messages yet — say hello to start the conversation.')
                       : t2('لا رسائل بعد في هذه المحادثة.', 'There are no messages in this conversation yet.')}
                   </span>
                   {userCanWrite() && (
                     <button class="tchat-empty-btn primary" onClick={focusComposer}>
                       {t2('اكتب أول رسالة', 'Write the first message')}
                     </button>
                   )}
                 </div>
               )}
            </div>
            {ideaThreadId && (() => {
              const ideaMessage = messages.find((message) => message.id === ideaThreadId);
              const idea = ideaMessage ? parseIdeaText(ideaMessage.text) : null;
              if (!ideaMessage || !idea) return null;
              const replies = ideaReplies(messages, ideaMessage.id);
              return (
                <aside class="tchat-idea-drawer" dir={ar ? 'rtl' : 'ltr'} lang={ar ? 'ar' : 'en'} role="dialog" aria-modal="false" aria-label={t2('مناقشة الفكرة', 'Idea discussion')}>
                  <div class="tchat-idea-drawer-head">
                    <div>
                      <span class="tchat-idea-label"><Lightbulb width={13} height={13} /> {t2('فكرة', 'Idea')}</span>
                      <strong dir="auto" lang={ar ? 'ar' : 'en'}>{idea.title}</strong>
                    </div>
                    <select
                      class={`tchat-idea-status tchat-idea-status-${deriveChatIdeaStatus(ideaMessage.id, ideaStates, replies.length)}`}
                      aria-label={t2('حالة الفكرة', 'Idea status')}
                      value={deriveChatIdeaStatus(ideaMessage.id, ideaStates, replies.length)}
                      disabled={!userCanWrite()}
                      onChange={(e: Event) => setIdeaStatus(ideaMessage.id, (e.target as HTMLSelectElement).value as ChatIdeaStatus)}
                    >
                      <option value="open">{ideaStatusLabel('open', ar)}</option>
                      <option value="discussing">{ideaStatusLabel('discussing', ar)}</option>
                      <option value="accepted">{ideaStatusLabel('accepted', ar)}</option>
                      <option value="rejected">{ideaStatusLabel('rejected', ar)}</option>
                    </select>
                    <button class="tchat-x" type="button" onClick={closeIdeaThread} aria-label={t2('إغلاق نقاش الفكرة', 'Close idea discussion')}>
                      <X width={15} height={15} />
                    </button>
                  </div>
                  {idea.details && <p class="tchat-idea-drawer-summary" dir="auto" lang={ar ? 'ar' : 'en'}>{idea.details}</p>}
                  <div class="tchat-idea-drawer-actions">
                    <button
                      type="button"
                      class={`tchat-idea-vote${(ideaMessage.reactions?.['👍'] || []).includes(meId) ? ' active' : ''}`}
                      aria-pressed={(ideaMessage.reactions?.['👍'] || []).includes(meId)}
                      onClick={() => void doToggleReaction(ideaMessage.id, '👍')}
                      disabled={!userCanWrite()}
                    >
                      <ThumbsUp width={14} height={14} />
                      {(ideaMessage.reactions?.['👍'] || []).length}
                    </button>
                    <button
                      type="button"
                      class="btn-primary sm"
                      disabled={!userCanWrite()}
                      onClick={() => {
                        setComposer((current) => ({ ...current, replyTo: ideaMessage }));
                        closeIdeaThread();
                        requestAnimationFrame(() => taRef.current?.focus());
                      }}
                    >
                      <MessageSquareReply width={14} height={14} />
                      {t2('أضف رأياً', 'Add a reply')}
                    </button>
                  </div>
                  <div class="tchat-idea-replies" aria-label={t2('ردود نقاش الفكرة', 'Idea discussion replies')}>
                    {replies.length === 0 ? (
                      <div class="tchat-idea-empty">{t2('لا ردود بعد. كن أول من يناقش الفكرة.', 'No replies yet. Start the discussion.')}</div>
                    ) : replies.map((reply) => (
                      <button
                        type="button"
                        key={reply.id}
                        class="tchat-idea-reply"
                        onClick={() => jumpToMessage(reply.id)}
                      >
                        <Avatar name={reply.username} avatar={avatarUrl(reply.userId, active?.members.find((member) => member.userId === reply.userId)?.avatarExt)} size={28} decorative={true} />
                        <span>
                          <span class="tchat-idea-reply-head">
                            <strong>{reply.username}</strong>
                            <time>{fmtTime(reply.createdAt)}</time>
                          </span>
                          <span class="tchat-idea-reply-text" dir="auto" lang={ar ? 'ar' : 'en'}>{(reply.text || '').replace(/\s+/g, ' ').trim() || '📎'}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </aside>
              );
            })()}
            {/* Stay mounted: unmounting mid-focus drops focus to <body>. visibility
              removes it from the tab order + a11y tree, disabled blocks clicks. */}
            <button
              class="tchat-jump-bottom"
              onClick={(e: MouseEvent) => {
                // e.detail === 0 means a keyboard activation (Enter/Space).
                // Instant jump for keyboard: a focused container + smooth scroll
                // conflict in Chromium (focus trims the animation), so keyboard
                // users get an instant jump and then focus moves to the list.
                const fromKeyboard = e.detail === 0;
                jumpToBottom(fromKeyboard);
                if (fromKeyboard) {
                  requestAnimationFrame(() => listRef.current?.focus());
                }
              }}
              aria-label={missedCount > 0
                ? t2(`انتقل للأحدث · ${missedCount} رسائل جديدة`, `Jump to latest · ${missedCount} new messages`)
                : t2('انتقل للأحدث', 'Jump to latest')}
              title={t2('انتقل للأحدث', 'Jump to latest')}
              disabled={!showJump}
              aria-hidden={!showJump}
              tabIndex={showJump ? 0 : -1}
              style={showJump ? undefined : 'visibility:hidden'}
            >
              <ArrowDownToLine width={16} height={16} />
              {missedCount > 0 && <span class="tchat-jump-badge" aria-hidden="true">{missedCount > 99 ? '99+' : missedCount}</span>}
            </button>
            <div role="status" aria-live="polite" class="sr-only">{deletedNotice}</div>

            {/* typing row */}
            {typing.length > 0 && (
              <div class="tchat-typing" role="status">
                <span class="tchat-typing-dots" aria-hidden="true"><i /><i /><i /></span>
                {fmtTyping(typing.map((u) => u.username), ar)}
              </div>
            )}

            {error && <div class="form-error" role="alert">{error}</div>}

            {/* The visual notice is hidden from assistive tech so its text is not
                announced twice; the always-mounted sr-only twin owns the live region. */}
            <div class="tchat-attach-notice" aria-hidden="true">{attachNotice}</div>
            <div role="status" aria-live="polite" class="sr-only">{attachNotice}</div>

            {/* composer */}
            {userCanWrite() ? (
              <div class="tchat-composer">
                {composer.replyTo && (
                  <div class="tchat-composer-reply">
                    {t2('رداً على', 'Replying to')} {composer.replyTo.username}: {(composer.replyTo.text || '').slice(0, 60) || '📎'}
                    <button class="tchat-x" onClick={() => setComposer((c) => ({ ...c, replyTo: undefined }))} aria-label={t2('إلغاء الرد', 'Cancel reply')}>
                      <X width={12} height={12} />
                    </button>
                  </div>
                )}
                {uploading > 0 && (
                  <div class="tchat-uploading" role="status" aria-live="polite">
                    <Loader2 width={13} height={13} class="icon spin" />
                    {t2(`جارٍ رفع ${uploading} ملف…`, `Uploading ${uploading} file(s)…`)}
                  </div>
                )}
                 {composer.attachments.map((a) => (
                   <div class="tchat-composer-att" key={a.id}>
                     {isInlineImage(a.name, a.kind) && <AttachImage id={a.id} alt={a.name || t2('مرفق', 'Attachment')} />}
                     <span class="dim">{a.name || t2('مرفق', 'Attachment')}</span>
                     <button class="tchat-x" onClick={() => setComposer((c) => ({ ...c, attachments: c.attachments.filter((x) => x.id !== a.id) }))} aria-label={t2('إزالة المرفق', 'Remove attachment')}>
                       <X width={12} height={12} />
                     </button>
                   </div>
                 ))}
                 {ideaComposerOpen && (
                   <div class="tchat-idea-composer" dir={ar ? 'rtl' : 'ltr'} lang={ar ? 'ar' : 'en'} role="dialog" aria-label={t2('إنشاء فكرة', 'Create idea')}>
                     <div class="tchat-idea-composer-head">
                       <span><Lightbulb width={15} height={15} /> {t2('فكرة جديدة', 'New idea')}</span>
                       <button
                         type="button"
                         class="tchat-x"
                         onClick={() => setIdeaComposerOpen(false)}
                         aria-label={t2('إغلاق محرر الفكرة', 'Close idea editor')}
                       >
                         <X width={13} height={13} />
                       </button>
                     </div>
                     <input
                       class="tchat-idea-title-input"
                       value={ideaTitle}
                       maxLength={120}
                       dir="auto"
                       lang={ar ? 'ar' : 'en'}
                       placeholder={t2('عنوان الفكرة', 'Idea title')}
                       aria-label={t2('عنوان الفكرة', 'Idea title')}
                       onInput={(e: Event) => setIdeaTitle((e.target as HTMLInputElement).value)}
                       onKeyDown={(e: KeyboardEvent) => {
                         if (e.isComposing) return;
                         if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                           e.preventDefault();
                           if (ideaTitle.trim()) void createIdea();
                         }
                       }}
                     />
                     <textarea
                       class="tchat-idea-details-input"
                       value={ideaDetails}
                       maxLength={1800}
                       rows={3}
                       dir="auto"
                       lang={ar ? 'ar' : 'en'}
                       placeholder={t2('اشرح الفكرة، البدائل، والأثر المتوقع…', 'Explain the idea, alternatives, and expected impact…')}
                       aria-label={t2('تفاصيل الفكرة', 'Idea details')}
                       onInput={(e: Event) => setIdeaDetails((e.target as HTMLTextAreaElement).value)}
                       onKeyDown={(e: KeyboardEvent) => {
                         if (e.isComposing) return;
                         if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                           e.preventDefault();
                           if (ideaTitle.trim()) void createIdea();
                         }
                       }}
                     />
                     <div class="tchat-idea-composer-actions">
                       <span>{t2('Ctrl+Enter للنشر', 'Ctrl+Enter to publish')} · {ideaDetails.length}/1800</span>
                       <button class="btn-primary sm" type="button" disabled={!ideaTitle.trim() || sending} onClick={() => void createIdea()}>
                         {sending ? <Loader2 width={13} height={13} class="icon spin" /> : <Lightbulb width={13} height={13} />}
                         {t2('نشر الفكرة', 'Publish idea')}
                       </button>
                     </div>
                   </div>
                 )}
                 <div class="tchat-composer-row">
                   <div class="tchat-composer-pill">
                     <button
                       type="button"
                       class="tchat-pill-btn tchat-mobile-tools-trigger"
                       style={typeof window !== 'undefined' && window.innerWidth <= 640 ? { display: 'inline-flex' } : { display: 'none' }}
                       title={t2('إضافات المحادثة', 'Conversation tools')}
                       aria-label={t2('إضافات المحادثة', 'Conversation tools')}
                       aria-expanded={composerToolsOpen}
                       onClick={() => setComposerToolsOpen((open) => !open)}
                     >
                       <Plus width={18} height={18} />
                     </button>
                     <button
                       type="button"
                       class="tchat-pill-btn"
                       style={typeof window !== 'undefined' && window.innerWidth <= 640 ? { display: 'none' } : undefined}
                       title={t2('مشاركة فكرة', 'Share idea')}
                       aria-label={t2('مشاركة فكرة', 'Share idea')}
                       aria-expanded={ideaComposerOpen}
                       onClick={() => setIdeaComposerOpen((open) => !open)}
                     >
                       <Lightbulb width={18} height={18} />
                     </button>
                     <button
                       class="tchat-pill-btn"
                       style={typeof window !== 'undefined' && window.innerWidth <= 640 ? { display: 'none' } : undefined}
                       title={t2('إيموجي', 'Emoji')}
                       aria-label={t2('إيموجي', 'Emoji')}
                       aria-expanded={emojiPanelOpen}
                       onMouseDown={(e: MouseEvent) => e.preventDefault()}
                       onClick={() => setEmojiPanelOpen((o) => !o)}
                     >
                       <Smile width={18} height={18} />
                     </button>
                     <button
                       class="tchat-pill-btn"
                       style={typeof window !== 'undefined' && window.innerWidth <= 640 ? { display: 'none' } : undefined}
                       title={t2('إرفاق ملف', 'Attach file')}
                       aria-label={t2('إرفاق ملف', 'Attach file')}
                       onClick={() => fileInput.current?.click()}
                     >
                       <Paperclip width={18} height={18} />
                     </button>
                     <button
                       type="button"
                       class="tchat-pill-btn"
                       style={typeof window !== 'undefined' && window.innerWidth <= 640 ? { display: 'none' } : undefined}
                       title={t2('إدراج كتلة كود', 'Insert code block')}
                       aria-label={t2('إدراج كتلة كود', 'Insert code block')}
                       onMouseDown={(e: MouseEvent) => e.preventDefault()}
                       onClick={insertCodeBlock}
                     >
                       <FileCode2 width={17} height={17} />
                     </button>
                     <input
                       ref={fileInput}
                       type="file"
                       multiple
                       hidden
                       aria-label={t2('إرفاق ملفات', 'Attach files')}
                       onChange={(e: Event) => {
                         const el = e.target as HTMLInputElement;
                         if (el.files) void onPickAttachments(el.files);
                         el.value = '';
                       }}
                     />
                     {isRecording ? (
                       <div class="tchat-recording-inline" role="status">
                         <span class="tchat-recording-pulse" aria-hidden="true" />
                         <span class="tchat-recording-time">{Math.floor(recordTime / 60)}:{(recordTime % 60).toString().padStart(2, '0')}</span>
                         <button class="tchat-pill-btn danger" title={t2('إلغاء التسجيل', 'Discard recording')} aria-label={t2('إلغاء التسجيل', 'Discard recording')} onClick={cancelRecording}>
                           <Trash2 width={16} height={16} />
                         </button>
                       </div>
                     ) : (
                       <textarea
                         ref={taRef}
                         class="tchat-textarea"
                         placeholder={t2('اكتب رسالة…', 'Type a message…')}
                         aria-label={t2('اكتب رسالة', 'Type a message')}
                         aria-describedby="tchat-composer-hint"
                         aria-autocomplete="list"
                         aria-controls="tchat-mention-list"
                         aria-expanded={mentionOpen}
                         aria-activedescendant={mentionOpen ? `tchat-mention-${mentionActiveIndex}` : undefined}
                         rows={1}
                         maxLength={5000}
                         value={composer.text}
                         onPaste={(e: ClipboardEvent) => onPasteAttachments(e)}
                         onInput={(e: Event) => {
                           const el = e.target as HTMLTextAreaElement;
                           const v = el.value;
                           setComposer((c) => ({ ...c, text: v }));
                           setMentionDraft(findMentionDraft(v, el.selectionStart));
                           setMentionActiveIndex(0);
                           if (v.trim()) sock.sendTyping(active.id);
                           el.style.height = 'auto';
                           el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX)}px`;
                         }}
                         onClick={(e: MouseEvent) => {
                           const el = e.currentTarget as HTMLTextAreaElement;
                           setMentionDraft(findMentionDraft(el.value, el.selectionStart));
                         }}
                         onKeyUp={(e: KeyboardEvent) => {
                           if (e.key === 'Escape') return;
                           const el = e.currentTarget as HTMLTextAreaElement;
                           setMentionDraft(findMentionDraft(el.value, el.selectionStart));
                         }}
                         onKeyDown={(e: KeyboardEvent) => {
                           if (e.isComposing) return;
                           if (mentionOpen && e.key === 'ArrowDown') {
                             e.preventDefault();
                             setMentionActiveIndex((index) => (index + 1) % mentionSuggestions.length);
                             return;
                           }
                           if (mentionOpen && e.key === 'ArrowUp') {
                             e.preventDefault();
                             setMentionActiveIndex((index) => (index - 1 + mentionSuggestions.length) % mentionSuggestions.length);
                             return;
                           }
                           if (mentionOpen && e.key === 'Enter' && !e.shiftKey) {
                             e.preventDefault();
                             const selected = mentionSuggestions[mentionActiveIndex];
                             if (selected) insertMention(selected.username);
                             return;
                           }
                           if (e.key === 'Escape' && mentionDraft) {
                             e.preventDefault();
                             setMentionDraft(null);
                             return;
                           }
                           if (e.key === 'Escape' && composer.replyTo) {
                             e.preventDefault();
                             setComposer((c) => ({ ...c, replyTo: undefined }));
                             return;
                           }
                           if (e.key === 'Enter' && !e.shiftKey) {
                             e.preventDefault();
                             void doSend();
                           }
                         }}
                       />
                     )}
                   </div>
                   {composerToolsOpen && (
                     <div
                       class="tchat-mobile-tools"
                       role="menu"
                       aria-label={t2('إضافات المحادثة', 'Conversation tools')}
                       style={typeof window !== 'undefined' && window.innerWidth <= 640 ? { display: 'grid' } : { display: 'none' }}
                     >
                       <button
                         type="button"
                         role="menuitem"
                         onClick={() => {
                           setComposerToolsOpen(false);
                           setIdeaComposerOpen((open) => !open);
                         }}
                       >
                         <Lightbulb width={18} height={18} />
                         <span>{t2('فكرة', 'Idea')}</span>
                       </button>
                       <button
                         type="button"
                         role="menuitem"
                         onClick={() => {
                           setComposerToolsOpen(false);
                           setEmojiPanelOpen((open) => !open);
                         }}
                       >
                         <Smile width={18} height={18} />
                         <span>{t2('إيموجي', 'Emoji')}</span>
                       </button>
                       <button
                         type="button"
                         role="menuitem"
                         onClick={() => {
                           setComposerToolsOpen(false);
                           fileInput.current?.click();
                         }}
                       >
                         <Paperclip width={18} height={18} />
                         <span>{t2('إرفاق', 'Attach')}</span>
                       </button>
                       <button
                         type="button"
                         role="menuitem"
                         onClick={() => {
                           setComposerToolsOpen(false);
                           insertCodeBlock();
                         }}
                       >
                         <FileCode2 width={18} height={18} />
                         <span>{t2('كود', 'Code')}</span>
                       </button>
                     </div>
                   )}
                   {mentionOpen && (
                     <div
                       id="tchat-mention-list"
                       class="tchat-mention-menu"
                       role="listbox"
                       aria-label={t2('أعضاء الفريق', 'Team members')}
                     >
                       {mentionSuggestions.map((candidate, index) => {
                         const displayName = candidate.profile?.displayName || candidate.username;
                         return (
                           <button
                             type="button"
                             id={`tchat-mention-${index}`}
                             class={`tchat-mention-option${index === mentionActiveIndex ? ' active' : ''}`}
                             role="option"
                             aria-selected={index === mentionActiveIndex}
                             key={candidate.id}
                             onMouseDown={(e: MouseEvent) => e.preventDefault()}
                             onClick={() => insertMention(candidate.username)}
                           >
                             <Avatar name={displayName} avatar={avatarUrl(candidate.id, candidate.profile?.avatarExt)} size={28} decorative={true} />
                             <span class="tchat-mention-option-name">{displayName}</span>
                             <span class="tchat-mention-option-user">@{candidate.username}</span>
                           </button>
                         );
                       })}
                     </div>
                   )}
                   {isRecording ? (
                     <button class="tchat-send-fab stop" onClick={stopRecording} disabled={sending} title={t2('إيقاف وإرسال', 'Stop and send')} aria-label={t2('إيقاف وإرسال', 'Stop and send')}>
                       <span class="tchat-stop-square" aria-hidden="true" />
                     </button>
                   ) : (
                     <button
                       class={`tchat-send-fab${composer.text.trim() || composer.attachments.length || uploading > 0 ? '' : ' mic'}`}
                       onClick={() => {
                         if (uploading > 0) return;
                         if (composer.text.trim() || composer.attachments.length) void doSend();
                         else void startRecording();
                       }}
                       disabled={sending || uploading > 0}
                       title={uploading > 0
                         ? t2('انتظر انتهاء الرفع', 'Waiting for upload')
                         : composer.text.trim() || composer.attachments.length
                           ? t2('إرسال', 'Send')
                           : t2('تسجيل رسالة صوتية', 'Record a voice note')}
                       aria-label={uploading > 0
                         ? t2('انتظر انتهاء الرفع', 'Waiting for upload')
                         : composer.text.trim() || composer.attachments.length
                           ? t2('إرسال', 'Send')
                           : t2('تسجيل رسالة صوتية', 'Record a voice note')}
                     >
                       {uploading > 0 || sending
                         ? <Loader2 width={18} height={18} class="icon spin" />
                         : (composer.text.trim() || composer.attachments.length) ? <Send width={18} height={18} /> : <Mic width={18} height={18} />}
                     </button>
                   )}
                 </div>
                 {emojiPanelOpen && (
                   <ComposerEmojiPanel
                     onPick={(emoji) => insertEmojiAtCaret(emoji)}
                     onClose={() => setEmojiPanelOpen(false)}
                   />
                 )}
                 {composer.text.length > 4800 && (
                   <span class="tchat-char-counter" aria-live="off">{composer.text.length}/5000</span>
                 )}
                 <span class="tchat-composer-hint" id="tchat-composer-hint">
                   {t2('Enter للإرسال · Shift+Enter لسطر جديد', 'Enter to send · Shift+Enter for a new line')}
                 </span>

               </div>
            ) : viewerOnly ? (
              <div class="tchat-readonly" role="status">{t2('عارض — تستطيع قراءة هذه القناة بلا رد.', 'Viewer — you can read this channel but not reply.')}</div>
            ) : (
              <div class="tchat-readonly" role="status">{t2('المدراء فقط يرسلون في هذه القناة.', 'Only admins can send in this channel.')}</div>
            )}
          </>
        ) : (
          <div class="tchat-main-empty" role="status">
            <span class="tchat-empty-icon-wrap" aria-hidden="true"><MessageCircle width={30} height={30} class="icon" /></span>
            <h2>{channels.length
              ? t2('محادثات الفريق', 'Team conversations')
              : t2('ابدأ محادثة الفريق', 'Start a team conversation')}</h2>
            <p>{channels.length
              ? t2('اختر محادثة من القائمة لعرض الرسائل والرد عليها.', 'Choose a conversation from the list to read and reply.')
              : user?.role === 'viewer'
                ? t2('لا توجد محادثات متاحة بعد. اطلب من مدير إنشاء قناة للفريق.', 'No conversations are available yet. Ask an admin to create a team channel.')
                : t2('أنشئ قناة للفريق أو ابدأ رسالة مباشرة للعثور على محادثاتك هنا.', 'Create a team channel or start a direct message to find your conversations here.')}</p>
            <div class="tchat-empty-actions">
              <button class="tchat-empty-btn" onClick={() => setGuideOpen(true)}>
                <BookOpen width={15} height={15} /> {t2('دليل الاستخدام', 'Read the guide')}
              </button>
              {user?.role !== 'viewer' && (
                <>
                  <button class="tchat-empty-btn primary" onClick={() => setCreateOpen(true)}>
                    <Plus width={15} height={15} /> {t2('إنشاء قناة', 'Create a channel')}
                  </button>
                  <button class="tchat-empty-btn" onClick={() => setDirectOpen(true)}>
                    <UserIcon width={15} height={15} /> {t2('رسالة مباشرة', 'New direct message')}
                  </button>
                </>
              )}
              {channels.length > 0 && (
                <button class="tchat-empty-btn tchat-browse-btn" onClick={openRail}>
                  <Menu width={15} height={15} /> {t2('استعراض المحادثات', 'Browse conversations')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* create channel modal */}
      {createOpen && (
        <div
          class="modal-overlay"
          ref={createDialogRef}
          onMouseDown={(e: any) => { if (e.target === e.currentTarget) setCreateOpen(false); }}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.stopPropagation(); setCreateOpen(false); }
            trapTab(e, createDialogRef.current);
          }}
        >
          <form
            class="modal-card reauth-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="chat-create-title"
            onSubmit={(e: Event) => { e.preventDefault(); void createChannel(); }}
          >
            <div class="reauth-avatar" aria-hidden="true"><Plus width={24} height={24} /></div>
            <div class="reauth-title" id="chat-create-title" style="text-align:center">{t2('قناة جديدة', 'New channel')}</div>
            <p class="settings-hint" style="text-align:center">{t2('قناة للفريق كله — كل عضو يقرأ وينشر.', 'Team-wide channel — every member can read and post.')}</p>
            <div style="display:flex;flex-direction:column;gap:10px;margin-top:12px">
              <input
                class="input"
                placeholder={t2('اسم القناة', 'Channel name')}
                aria-label={t2('اسم القناة', 'Channel name')}
                value={newChannelName}
                onInput={(e: Event) => setNewChannelName((e.target as HTMLInputElement).value)}
              />
            </div>
            <div style="display:flex;gap:8px;margin-top:14px;justify-content:center">
              <button class="btn-ghost sm" type="button" onClick={() => setCreateOpen(false)}>{t('common.cancel')}</button>
              <button class="btn-primary sm" type="submit">{t2('إنشاء', 'Create')}</button>
            </div>
          </form>
        </div>
      )}

      {/* code block modal */}
      {codeBlockOpen && (
        <div
          class="modal-overlay tchat-code-overlay"
          ref={codeDialogRef}
          onMouseDown={(e: MouseEvent) => { if (e.target === e.currentTarget) closeCodeBlock(); }}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closeCodeBlock();
              return;
            }
            trapTab(e, codeDialogRef.current);
          }}
        >
          <section
            class="modal-card tchat-code-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tchat-code-title"
            dir={ar ? 'rtl' : 'ltr'}
          >
            <header class="tchat-code-head">
              <div>
                <span class="tchat-code-kicker"><FileCode2 width={15} height={15} /> {t2('كتلة كود', 'Code block')}</span>
                <h2 id="tchat-code-title">{t2('إضافة كود إلى المحادثة', 'Add code to the conversation')}</h2>
              </div>
              <button type="button" class="tchat-x" onClick={closeCodeBlock} aria-label={t2('إغلاق محرر الكود', 'Close code editor')}>
                <X width={16} height={16} />
              </button>
            </header>
            <div class="tchat-code-controls">
              <label>
                <span>{t2('لغة البرمجة', 'Programming language')}</span>
                <input
                  ref={codeLanguageRef}
                  class="input"
                  type="search"
                  dir="ltr"
                  value={codeLanguageQuery}
                  placeholder={t2('ابحث عن لغة…', 'Search language…')}
                  aria-label={t2('ابحث عن لغة البرمجة', 'Search programming language')}
                  onInput={(e: Event) => setCodeLanguageQuery((e.target as HTMLInputElement).value)}
                  onKeyDown={(e: KeyboardEvent) => {
                    if (e.isComposing) return;
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      codeTextRef.current?.focus();
                    }
                  }}
                />
              </label>
              <div class="tchat-code-language-wrap">
                <select
                  class="tchat-code-language"
                  aria-label={t2('اختر لغة البرمجة', 'Select programming language')}
                  value={codeAutoDetect ? 'auto' : codeLanguage}
                  dir="ltr"
                  onChange={(e: Event) => {
                    const value = (e.target as HTMLSelectElement).value;
                    if (value === 'auto') {
                      setCodeAutoDetect(true);
                      setCodeLanguage(detectCodeLanguage(codeText));
                    } else {
                      setCodeAutoDetect(false);
                      setCodeLanguage(normalizeCodeLanguage(value));
                    }
                  }}
                >
                  <option value="auto">{t2('كشف تلقائي', 'Detect automatically')}</option>
                  {CODE_LANGUAGES
                    .filter((language) => {
                      const query = codeLanguageQuery.trim().toLowerCase();
                      return !query || language.label.toLowerCase().includes(query) ||
                        language.value.includes(query) || language.aliases.some((alias) => alias.includes(query));
                    })
                    .map((language) => (
                      <option key={language.value} value={language.value}>{language.label}</option>
                    ))}
                </select>
                {codeAutoDetect && codeText.trim() && (
                  <span class="tchat-code-detected" role="status">
                    {t2(`تم الكشف: ${codeLanguageInfo(codeLanguage).label}`, `Detected: ${codeLanguageInfo(codeLanguage).label}`)}
                  </span>
                )}
              </div>
            </div>
            <div class="tchat-code-editor-wrap">
              <textarea
                ref={codeTextRef}
                class="tchat-code-editor"
                dir="ltr"
                lang="en"
                spellcheck={false}
                autocapitalize="off"
                autocomplete="off"
                value={codeText}
                maxLength={4500}
                placeholder={t2('اكتب الكود هنا…', 'Type or paste code here…')}
                aria-label={t2('محرر الكود', 'Code editor')}
                onInput={(e: Event) => {
                  const value = (e.target as HTMLTextAreaElement).value;
                  setCodeText(value);
                  if (codeAutoDetect) setCodeLanguage(detectCodeLanguage(value));
                }}
                onKeyDown={(e: KeyboardEvent) => {
                  if (e.isComposing) return;
                  if (e.key === 'Tab') {
                    e.preventDefault();
                    const el = e.currentTarget as HTMLTextAreaElement;
                    const start = el.selectionStart;
                    const end = el.selectionEnd;
                    const next = codeText.slice(0, start) + '  ' + codeText.slice(end);
                    setCodeText(next);
                    if (codeAutoDetect) setCodeLanguage(detectCodeLanguage(next));
                    requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2));
                  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    applyCodeBlock();
                  }
                }}
              />
            </div>
            <footer class="tchat-code-actions">
              <span class="tchat-code-count" aria-live="polite">{codeText.length}/4500</span>
              <div>
                <button type="button" class="btn-ghost sm" onClick={closeCodeBlock}>{t('common.cancel')}</button>
                <button type="button" class="btn-primary sm" disabled={!codeText.trim()} onClick={applyCodeBlock}>
                  <FileCode2 width={14} height={14} />
                  {t2('إدراج الكود', 'Insert code')}
                </button>
              </div>
            </footer>
          </section>
        </div>
      )}

      {/* direct modal */}
      {directOpen && (
        <div
          class="modal-overlay"
          ref={directDialogRef}
          onMouseDown={(e: any) => { if (e.target === e.currentTarget) setDirectOpen(false); }}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.stopPropagation(); setDirectOpen(false); }
            trapTab(e, directDialogRef.current);
          }}
        >
          <div class="modal-card reauth-card" role="dialog" aria-modal="true" aria-labelledby="chat-direct-title">
            <div class="reauth-avatar" aria-hidden="true"><UserIcon width={24} height={24} /></div>
            <div class="reauth-title" id="chat-direct-title" style="text-align:center">{t2('رسالة مباشرة جديدة', 'New direct message')}</div>
            <div class="tchat-user-picker">
              {allUsers
                .filter((u) => u.id !== meId)
                .map((u) => (
                  <div
                    class="tchat-user-row"
                    key={u.id}
                    role="button"
                    tabIndex={0}
                    aria-label={t2(`ابدأ رسالة مباشرة مع ${u.profile?.displayName || u.username}`, `Start a direct message with ${u.profile?.displayName || u.username}`)}
                    onClick={() => void startDirect(u.id)}
                    onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void startDirect(u.id); } }}
                  >
                    <Avatar name={u.profile?.displayName || u.username} avatar={avatarUrl(u.id, u.profile?.avatarExt)} size={26} />
                    <span>{u.profile?.displayName || u.username}</span>
                    <span class="dim" style="margin-left:auto">{u.role}</span>
                  </div>
                ))}
              {!allUsers.filter((u) => u.id !== meId).length && <div class="dim">{t2('لا أعضاء آخرين بعد.', 'No other members yet.')}</div>}
            </div>
            <div style="display:flex;gap:8px;margin-top:14px;justify-content:center">
              <button class="btn-ghost sm" onClick={() => setDirectOpen(false)}>{t('common.close')}</button>
            </div>
          </div>
        </div>
      )}

      {guideOpen && (
        <div
          class="modal-overlay"
          ref={guideDialogRef}
          onMouseDown={(e: MouseEvent) => { if (e.target === e.currentTarget) setGuideOpen(false); }}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.stopPropagation(); setGuideOpen(false); }
            trapTab(e, guideDialogRef.current);
          }}
        >
          <section
            class="modal-card tchat-guide-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tchat-guide-title"
            dir={ar ? 'rtl' : 'ltr'}
          >
            <header class="tchat-guide-header">
              <span class="tchat-guide-icon" aria-hidden="true"><BookOpen width={19} height={19} /></span>
              <div>
                <h2 id="tchat-guide-title">{t2('دليل دردشة الفريق', 'Team Chat guide')}</h2>
                <p>{t2('اكتب رسائل واضحة وشارك الكود وأشر إلى زملائك بسهولة.', 'Write clear messages, share code, and mention teammates.')}</p>
              </div>
              <button
                type="button"
                class="btn btn-icon btn-sm tchat-guide-close"
                ref={guideCloseRef}
                onClick={() => setGuideOpen(false)}
                aria-label={t2('إغلاق الدليل', 'Close guide')}
              >
                <X width={17} height={17} />
              </button>
            </header>

            <section class="tchat-guide-section">
              <h3><FileCode2 width={16} height={16} />{t2('كتابة ومشاركة الكود', 'Writing and sharing code')}</h3>
              <p>{t2('اضغط زر </> واختر لغة البرمجة ثم اكتب الكود في محرر خاص لاتجاهه. استخدم Ctrl+Enter لإدراج الكتلة ثم أرسل الرسالة كالمعتاد.', 'Use the </> button, choose a programming language, and write in the dedicated code editor. Press Ctrl+Enter to insert the block, then send the message normally.')}</p>
              <pre class="tchat-guide-code" dir="ltr"><code>{'```ts\nconst ready = true;\n```'}</code></pre>
              <p>{t2('للكود القصير داخل السطر، أحِطه بعلامة backtick واحدة مثل ', 'For short inline code, wrap it in single backticks, like ')}<code class="tchat-guide-inline-code">`src/app.ts`</code>{t2('. استخدم Shift+Enter لسطر جديد دون إرسال.', '. Use Shift+Enter for a new line without sending.')}</p>
            </section>

            <section class="tchat-guide-section">
              <h3><UserIcon width={16} height={16} />{t2('الإشارة إلى عضو', 'Mention a teammate')}</h3>
              <p>{t2('اكتب @ في قناة الفريق أو المشروع، ثم اختر العضو من القائمة أو تابع كتابة اسم المستخدم. أكّد الاختيار بـ Enter؛ وستظهر الإشارة مميزة في الرسالة.', 'Type @ in a team or project channel, then choose a teammate or continue typing their username. Press Enter to select; the mention is highlighted in the message.')}</p>
              <div class="tchat-guide-example" dir="ltr">@username — please review this change</div>
            </section>

            <section class="tchat-guide-section tchat-guide-shortcuts">
              <h3><MessageCircle width={16} height={16} />{t2('اختصارات سريعة', 'Quick tips')}</h3>
              <ul>
                <li>{t2('Enter يرسل الرسالة؛ Shift+Enter يضيف سطراً جديداً.', 'Enter sends; Shift+Enter adds a new line.')}</li>
                <li>{t2('استخدم زر الرد لربط رسالتك برسالة سابقة.', 'Use Reply to link your message to an earlier one.')}</li>
                <li>{t2('يمكنك إرفاق ملفات وصور من زر المشبك.', 'Attach files and images with the paperclip button.')}</li>
              </ul>
            </section>
          </section>
        </div>
      )}

      {/* delete confirm */}
      <ConfirmModal
        open={!!deleteTarget}
        danger
        title={t2(`حذف #${deleteTarget?.name || ''}؟`, `Delete #${deleteTarget?.name || ''}?`)}
        confirmLabel={t('common.delete')}
        onConfirm={() => void runDelete()}
        onCancel={() => setDeleteTarget(null)}
        message={t2('يحذف هذا القناة وكل رسائلها ولا يمكن التراجع.', 'This deletes the channel and all its messages. This cannot be undone.')}
      />

      {/* message delete confirm */}
      <ConfirmModal
        open={!!deleteMsgTarget}
        danger
        title={t2('حذف الرسالة؟', 'Delete message?')}
        confirmLabel={t('common.delete')}
        onConfirm={() => void doDeleteMessage()}
        onCancel={() => setDeleteMsgTarget(null)}
        message={t2('ستُحذف هذه الرسالة نهائياً ولا يمكن التراجع.', 'This message will be permanently deleted. This cannot be undone.')}
      />

      {/* attachment lightbox */}
      {lightbox && (
        <AttachmentLightbox
          images={lightbox.images}
          index={lightbox.index}
          onClose={() => setLightbox(null)}
          onIndexChange={(i) => setLightbox((lb) => (lb ? { ...lb, index: i } : lb))}
        />
      )}

      {/* WhatsApp-style message action menu (contextmenu / long-press / ⋮) */}
      {ctxMenu && (() => {
        const msg = messages.find((m) => m.id === ctxMenu.msgId);
        if (!msg) return null;
        const isMine = msg.userId === meId;
        return (
          <MessageContextMenu
            message={msg}
            mine={isMine}
            canDeleteMsg={isMine || user?.role === 'admin' || canManageChannel()}
            canWrite={userCanWrite()}
            anchorRect={ctxMenu.rect}
            onAction={(a, emoji) => { void handleMsgAction(msg, a, emoji); }}
            onClose={() => setCtxMenu(null)}
          />
        );
      })()}
    </div>
  );
}