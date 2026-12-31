import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  Plus,
  StickyNote,
  CheckSquare,
  Link2,
  MousePointer2,
  ZoomIn,
  ZoomOut,
  Maximize,
  Undo2,
  Redo2,
  Trash2,
  Sparkles,
  Lock,
  Copy,
  CopyPlus,
  BringToFront,
  SendToBack,
  Home,
  Rows3,
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  X,
  Pencil,
  ClipboardPaste,
  Maximize2,
  Minimize2,
  ImageDown,
  ClipboardList,
  Globe,
  Search,
  Keyboard,
  Map as MapIcon,
  TextAlignStart,
  TextAlignCenter,
  TextAlignEnd,
  Frame,
  Type,
  Image as ImageIcon,
  Database,
  Server,
  Cloud,
  Braces,
  FileText,
  User,
} from 'lucide-preact';
import {
  getProjectCanvas,
  saveProjectCanvas,
  sendProjectCanvasOps,
  getProjectNotes,
  saveProjectNotes,
  avatarUrl,
  CANVAS_EDGE_LABEL_MAX,
  CANVAS_MAX_IMAGES,
  CANVAS_IMAGE_MAX_BYTES,
  CANVAS_IMAGE_MAX_DATA_URL_LEN,
  CANVAS_IMAGE_ALT_MAX,
} from '../api';
import type { CanvasNode, CanvasColor, ProjectCanvas, CanvasNodeType, CanvasEdge, CanvasSection, NoteItem, CanvasOp, CanvasShapeKind } from '../api';
import { useI18n } from '../i18n';
import { fmtBytes } from '../lib/size';
import { ConfirmModal } from './ConfirmModal';
import { useCanvasCursors, peerColor } from '../useCanvasCursors';

/**
 * ProjectCanvas — an infinite pan/zoom whiteboard for planning one project.
 *
 * The document itself is camera-free: nodes live at absolute world
 * coordinates and the client view (pan/zoom) is purely local. Edits mutate a
 * local mirror, autosave debounces ~900ms (with a slow auto-retry when the
 * save fails), and Ctrl+Z/Y walk a snapshot history. Viewers (readOnly) can
 * pan/zoom but not edit.
 *
 * Pro interactions: shift+click multi-select, marquee select, arrow-key
 * nudge, Ctrl+A select-all, Ctrl+S force-save, double-click empty space to
 * create, drag-to-connect with a live rubber line, trackpad pinch zoom and a
 * per-project persisted camera (survives reloads).
 */

const HISTORY_DEPTH = 60;
const MAX_NODES = 200;
const MAX_EDGES = 400;
const MAX_TEXT = 2000;
const MIN_Z = 0.2;
const MAX_Z = 3;
const CANVAS_OPS_BATCH_SIZE = 40;
const CANVAS_FONT_SIZES = [13, 14, 16, 18, 20, 24, 32];
const MINIMAP_WIDTH = 180;
const MINIMAP_HEIGHT = 116;
const MINIMAP_PADDING = 12;
/** Coarse step for arrow-key nudging (fine = 4px, with Shift = 20px). */
const NUDGE_FINE = 4;
const NUDGE_COARSE = 20;

const COLORS: CanvasColor[] = ['yellow', 'blue', 'red', 'green'];

/** Programmer shape kinds, in menu order — add-menu, ctx conversion and the
 *  empty-canvas ctx create group all iterate this one list. `rect` is NOT
 *  offered: it survives only as the internal generic fallback (addNode
 *  default / legacy coerced nodes) and renders as a rounded rect. */
const SHAPE_KINDS: { kind: CanvasShapeKind; Icon: typeof Database; labelKey: string }[] = [
  { kind: 'database', Icon: Database, labelKey: 'canvas.shapeDatabase' },
  { kind: 'server', Icon: Server, labelKey: 'canvas.shapeServer' },
  { kind: 'cloud', Icon: Cloud, labelKey: 'canvas.shapeCloud' },
  { kind: 'api', Icon: Braces, labelKey: 'canvas.shapeApi' },
  { kind: 'queue', Icon: Rows3, labelKey: 'canvas.shapeQueue' },
  { kind: 'document', Icon: FileText, labelKey: 'canvas.shapeDocument' },
  { kind: 'actor', Icon: User, labelKey: 'canvas.shapeActor' },
];

const SHAPE_DIMS: Partial<Record<CanvasShapeKind, { w: number; h: number }>> = {
  database: { w: 184, h: 132 },
  server: { w: 204, h: 144 },
  cloud: { w: 224, h: 124 },
  actor: { w: 144, h: 168 },
};

/** PNG export ink palette (fixed hex — CSS vars can't be read offscreen). */
const EXPORT_COLORS: Record<CanvasColor, string> = {
  yellow: '#3a3122',
  blue: '#1f2b44',
  red: '#42232a',
  green: '#1c3327',
};
/**
 * Measure a text line's real pixel width via canvas — Arabic (and any
 * non-Latin script) has almost no relation between character count and
 * width, so the char-count wrap produced wildly overflowing exports.
 */
let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(text: string, font: string): number {
  try {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    if (!measureCtx) return text.length * 7.2;
    measureCtx.font = font;
    return measureCtx.measureText(text).width;
  } catch {
    return text.length * 7.2;
  }
}

/** Pixel-width word wrap (accurate for Arabic/RTL and emoji too). */
function wrapExportTextPx(text: string, maxPx: number, font: string): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { out.push(''); continue; }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && textWidth(candidate, font) > maxPx) { out.push(line); line = word; }
      else line = candidate;
    }
    if (line) out.push(line);
  }
  return out.slice(0, 20);
}

/**
 * Diff two board documents into a minimal op batch. Additions come first so
 * later operations can safely refer to the new nodes and edges.
 */
function diffDocs(prev: ProjectCanvas, next: ProjectCanvas): CanvasOp[] {
  const ops: CanvasOp[] = [];
  const prevNodes = new Map(prev.nodes.map((n) => [n.id, n]));
  const nextNodes = new Map(next.nodes.map((n) => [n.id, n]));
  const prevSections = new Map((prev.sections ?? []).map((s) => [s.id, s]));
  const nextSections = new Map((next.sections ?? []).map((s) => [s.id, s]));

  for (const s of next.sections ?? []) {
    if (!prevSections.has(s.id)) ops.push({ op: 'sec-add', section: { id: s.id, name: s.name, color: s.color } });
  }
  for (const n of next.nodes) {
    const before = prevNodes.get(n.id);
    if (!before) { ops.push({ op: 'node-add', node: n }); continue; }
    const patch: CanvasOp['patch'] = {};
    if (before.text !== n.text) patch.text = n.text;
    if (before.x !== n.x) patch.x = n.x;
    if (before.y !== n.y) patch.y = n.y;
    if (before.w !== n.w) patch.w = n.w;
    if (before.h !== n.h) patch.h = n.h;
    if (before.color !== n.color) patch.color = n.color;
    if (before.done !== n.done) patch.done = n.done;
    if (before.section !== n.section) patch.section = n.section ?? null;
    if (before.fontSize !== n.fontSize) patch.fontSize = n.fontSize;
    if (before.textAlign !== n.textAlign) patch.textAlign = n.textAlign;
    if (before.align !== n.align) patch.align = n.align;
    if (before.shape !== n.shape) patch.shape = n.shape;
    if (before.alt !== n.alt) patch.alt = n.alt;
    if (before.parent !== n.parent) patch.parent = n.parent ?? null;
    if (Object.keys(patch).length) ops.push({ op: 'node-patch', id: n.id, patch });
  }

  const survivingIds = new Set(next.nodes.map((n) => n.id));
  const previousOrder = prev.nodes.filter((n) => survivingIds.has(n.id)).map((n) => n.id);
  const nextIds = new Set(prev.nodes.map((n) => n.id));
  const workingOrder = [
    ...previousOrder,
    ...next.nodes.filter((n) => !nextIds.has(n.id)).map((n) => n.id),
  ];
  const desiredOrder = next.nodes.map((n) => n.id);
  const sameOrder = (left: string[], right: string[]) =>
    left.length === right.length && left.every((id, index) => id === right[index]);

  if (!sameOrder(workingOrder, desiredOrder)) {
    let moveToBack: string[] | null = null;
    let moveToFront: string[] | null = null;
    for (let count = 1; count <= desiredOrder.length; count++) {
      const front = desiredOrder.slice(0, count);
      const frontSet = new Set(front);
      if (sameOrder(workingOrder.filter((id) => !frontSet.has(id)), desiredOrder.slice(count))) {
        moveToBack = front;
        break;
      }
    }
    for (let count = 1; count <= desiredOrder.length; count++) {
      const back = desiredOrder.slice(-count);
      const backSet = new Set(back);
      if (sameOrder(workingOrder.filter((id) => !backSet.has(id)), desiredOrder.slice(0, -count))) {
        moveToFront = back;
        break;
      }
    }
    if (moveToBack && (!moveToFront || moveToBack.length <= moveToFront.length)) {
      for (const id of moveToBack.slice().reverse()) ops.push({ op: 'node-z', id, to: 'back' });
    } else if (moveToFront) {
      for (const id of moveToFront) ops.push({ op: 'node-z', id, to: 'front' });
    }
  }

  for (const e of next.edges) {
    const before = prev.edges.find((x) => x.from === e.from && x.to === e.to);
    if (!before) {
      ops.push({
        op: 'edge-add',
        edge: { id: e.id, from: e.from, to: e.to, ...(e.label ? { label: e.label } : {}), ...(e.labelSize !== undefined ? { labelSize: e.labelSize } : {}) },
      });
    } else if (before.label !== e.label || before.labelSize !== e.labelSize) {
      ops.push({
        op: 'edge-patch', id: before.id,
        ...(before.label !== e.label ? { label: e.label ?? null } : {}),
        ...(before.labelSize !== e.labelSize ? { labelSize: e.labelSize ?? null } : {}),
      });
    }
  }
  for (const e of prev.edges) {
    if (!next.edges.some((x) => x.from === e.from && x.to === e.to)) ops.push({ op: 'edge-del', id: e.id });
  }
  for (const n of prev.nodes) {
    if (!nextNodes.has(n.id)) ops.push({ op: 'node-del', id: n.id });
  }
  for (const s of prev.sections ?? []) {
    if (!nextSections.has(s.id)) ops.push({ op: 'sec-del', id: s.id });
  }
  return ops;
}

/**
 * Merge a remote op batch into the local document. Idempotent semantics
 * mirror the server (node-add on an existing id and unknown-id patches are
 * no-ops), so an echoed or replayed batch never corrupts the board.
 */
function applyRemoteOps(doc: ProjectCanvas, ops: CanvasOp[]): ProjectCanvas {
  let nodes = [...doc.nodes];
  let edges = [...doc.edges];
  let sections = [...(doc.sections ?? [])];
  for (const rawOp of ops) {
    if (!rawOp || typeof rawOp !== 'object') continue;
    switch (rawOp.op) {
      case 'node-add': {
        const n = rawOp.node;
        if (n && !nodes.some((x) => x.id === n.id)) nodes.push(n);
        break;
      }
      case 'node-patch': {
        if (!rawOp.id || !rawOp.patch) break;
        nodes = nodes.map((n) => {
          if (n.id !== rawOp.id) return n;
          const { section, parent, ...patch } = rawOp.patch;
          const merged: CanvasNode = { ...n, ...patch };
          if (section !== undefined) {
            if (section === null) delete merged.section;
            else merged.section = section;
          }
          if (parent !== undefined) {
            if (parent === null) delete merged.parent;
            else merged.parent = parent;
          }
          return merged;
        });
        break;
      }
      case 'node-del': {
        if (!rawOp.id) break;
        nodes = nodes.filter((n) => n.id !== rawOp.id);
        edges = edges.filter((e) => e.from !== rawOp.id && e.to !== rawOp.id);
        break;
      }
      case 'node-z': {
        const index = nodes.findIndex((n) => n.id === rawOp.id);
        if (index < 0) break;
        const [node] = nodes.splice(index, 1);
        if (rawOp.to === 'front') nodes.push(node);
        else nodes.unshift(node);
        break;
      }
      case 'edge-add': {
        const e = rawOp.edge;
        if (e && !edges.some((x) => x.id === e.id) && !edges.some((x) => x.from === e.from && x.to === e.to)) edges.push(e);
        break;
      }
      case 'edge-patch': {
        if (rawOp.label === undefined && rawOp.labelSize === undefined) break;
        edges = edges.map((edge) => {
          if (edge.id !== rawOp.id) return edge;
          const updated = { ...edge };
          if (rawOp.label !== undefined) {
            if (rawOp.label === null) delete updated.label;
            else updated.label = rawOp.label;
          }
          if (rawOp.labelSize !== undefined) {
            if (rawOp.labelSize === null) delete updated.labelSize;
            else updated.labelSize = rawOp.labelSize;
          }
          return updated;
        });
        break;
      }
      case 'edge-del': {
        if (!rawOp.id) break;
        edges = edges.filter((e) => e.id !== rawOp.id);
        break;
      }
      case 'sec-add': {
        const s = rawOp.section;
        if (s && !sections.some((x) => x.id === s.id)) sections.push(s);
        break;
      }
      case 'sec-del': {
        if (!rawOp.id) break;
        sections = sections.filter((s) => s.id !== rawOp.id);
        nodes = nodes.map((n) => (n.section === rawOp.id ? { ...n, section: undefined } : n));
        break;
      }
      default:
        break; // unknown op kinds are skipped forward-compatibly
    }
  }
  return { ...doc, nodes, edges, ...(sections.length ? { sections } : {}) };
}

interface ViewState {
  x: number;
  y: number;
  z: number;
}

function freshId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

const CLIPBOARD_IMAGE_SRC_RE = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=\r\n]+)$/;
const CLIPBOARD_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// Clipboard accepts the 7 programmer kinds + legacy `rect`. Removed classic
// kinds (ellipse/diamond/triangle) from old-client payloads coerce to `rect`
// in sanitizeClipboardPayload below (never forwarded to the strict backend).
const CLIPBOARD_SHAPES: CanvasShapeKind[] = ['rect', ...SHAPE_KINDS.map((s) => s.kind)];

function isClipboardImageSrc(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > CANVAS_IMAGE_MAX_DATA_URL_LEN) return false;
  if (/[<>"']/.test(v)) return false;
  const match = v.match(CLIPBOARD_IMAGE_SRC_RE);
  if (!match) return false;
  const payload = match[2].replace(/\s+/g, '');
  if (payload.length === 0 || payload.length % 4 !== 0) return false;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload)) return false;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  if (padding === 2 && (CLIPBOARD_B64.indexOf(payload[payload.length - 3]) & 0x0f) !== 0) return false;
  if (padding === 1 && (CLIPBOARD_B64.indexOf(payload[payload.length - 2]) & 0x03) !== 0) return false;
  const decodedBytes = (payload.length * 3) / 4 - padding;
  if (decodedBytes <= 0 || decodedBytes > CANVAS_IMAGE_MAX_BYTES) return false;
  try {
    const head = atob(payload.slice(0, 16));
    const byteAt = (i: number) => head.charCodeAt(i) || 0;
    const kind = match[1];
    if (kind === 'png') return decodedBytes >= 8 && byteAt(0) === 0x89 && byteAt(1) === 0x50 && byteAt(2) === 0x4e && byteAt(3) === 0x47 && byteAt(4) === 0x0d && byteAt(5) === 0x0a && byteAt(6) === 0x1a && byteAt(7) === 0x0a;
    if (kind === 'jpeg') return decodedBytes >= 3 && byteAt(0) === 0xff && byteAt(1) === 0xd8 && byteAt(2) === 0xff;
    if (kind === 'gif') return decodedBytes >= 6 && (head.startsWith('GIF87a') || head.startsWith('GIF89a'));
    if (kind === 'webp') return decodedBytes >= 12 && head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP';
  } catch {
    return false;
  }
  return false;
}

/** Defensive shape for anything parsed out of a system clipboard. */
function sanitizeClipboardPayload(nodes: unknown, edges: unknown): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const clean: CanvasNode[] = [];
  const rawNodes = Array.isArray(nodes) ? nodes.slice(0, MAX_NODES) : [];
  let imageCount = 0;
  for (const raw of rawNodes) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const type = r.type;
    if (type !== 'note' && type !== 'card' && type !== 'shape' && type !== 'frame' && type !== 'text' && type !== 'image') continue;
    const num = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
    const base: CanvasNode = {
      id: typeof r.id === 'string' && r.id ? r.id : freshId('n'),
      type,
      x: clamp(num(r.x, 0), -100_000, 100_000),
      y: clamp(num(r.y, 0), -100_000, 100_000),
      w: clamp(num(r.w, type === 'text' ? 260 : type === 'shape' ? 160 : type === 'frame' ? 420 : type === 'image' ? 240 : 220), 60, 900),
      h: clamp(num(r.h, type === 'card' ? 120 : type === 'text' ? 60 : type === 'shape' ? 120 : type === 'frame' ? 280 : type === 'image' ? 160 : 100), 40, 900),
      ...(typeof r.section === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(r.section) ? { section: r.section } : {}),
      ...(typeof r.parent === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(r.parent) ? { parent: r.parent } : {}),
    };
    if (type === 'image') {
      if (!isClipboardImageSrc(r.src)) continue;
      if (imageCount >= CANVAS_MAX_IMAGES) continue;
      imageCount += 1;
      clean.push({
        ...base,
        src: r.src,
        ...(typeof r.alt === 'string' && r.alt ? { alt: r.alt.slice(0, CANVAS_IMAGE_ALT_MAX) } : {}),
      });
      continue;
    }
    const color: CanvasColor = COLORS.includes(r.color as CanvasColor) ? (r.color as CanvasColor) : 'yellow';
    const text = typeof r.text === 'string' ? r.text.slice(0, MAX_TEXT) : '';
    const fontSize = typeof r.fontSize === 'number' && Number.isFinite(r.fontSize) ? clamp(Math.round(r.fontSize), 10, 36) : undefined;
    const textAlign = r.textAlign === 'left' || r.textAlign === 'center' || r.textAlign === 'right' ? r.textAlign : undefined;
    if (type === 'shape') {
      const shape: CanvasShapeKind = CLIPBOARD_SHAPES.includes(r.shape as CanvasShapeKind) ? (r.shape as CanvasShapeKind) : 'rect';
      const align = r.align === 'left' || r.align === 'center' || r.align === 'right' ? r.align : undefined;
      clean.push({ ...base, text, color, shape, ...(align ? { align } : {}), ...(fontSize !== undefined ? { fontSize } : {}) });
    } else if (type === 'frame') {
      clean.push({ ...base, text, color, ...(fontSize !== undefined ? { fontSize } : {}) });
    } else if (type === 'text') {
      clean.push({
        ...base, text, color,
        ...(fontSize !== undefined ? { fontSize } : {}),
        ...(textAlign ? { textAlign } : {}),
      });
    } else {
      clean.push({
        ...base, text, color, done: r.done === true,
        ...(fontSize !== undefined ? { fontSize } : {}),
        ...(textAlign ? { textAlign } : {}),
      });
    }
  }
  const ids = new Set(clean.map((n) => n.id));
  for (const n of clean) {
    if (n.parent && !ids.has(n.parent)) delete n.parent;
    if (n.parent === n.id) delete n.parent;
  }
  const byIdClean = new Map(clean.map((n) => [n.id, n]));
  for (const n of clean) {
    const visited = new Set<string>([n.id]);
    let cur: CanvasNode = n;
    while (cur.parent) {
      const parentId = cur.parent;
      if (visited.has(parentId)) { delete cur.parent; break; }
      visited.add(parentId);
      const next = byIdClean.get(parentId);
      if (!next) break;
      cur = next;
    }
  }
  const cleanEdges: CanvasEdge[] = [];
  const rawEdges = Array.isArray(edges) ? edges.slice(0, MAX_EDGES) : [];
  for (const raw of rawEdges) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.from !== 'string' || typeof r.to !== 'string') continue;
    if (!ids.has(r.from) || !ids.has(r.to) || r.from === r.to) continue;
    const label = typeof r.label === 'string' ? r.label.slice(0, CANVAS_EDGE_LABEL_MAX) : '';
    const labelSize = typeof r.labelSize === 'number' && Number.isFinite(r.labelSize) ? clamp(Math.round(r.labelSize), 10, 36) : undefined;
    cleanEdges.push({ id: freshId('e'), from: r.from, to: r.to, ...(label ? { label } : {}), ...(labelSize !== undefined ? { labelSize } : {}) });
  }
  return { nodes: clean, edges: cleanEdges };
}

export function ProjectCanvas({ slug, readOnly }: { slug: string; readOnly?: boolean }) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null as HTMLDivElement | null);
  const [doc, setDoc] = useState<ProjectCanvas | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'dirty' | 'saving' | 'saved'>('saved');
  const [savedAt, setSavedAt] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenSavedViewRef = useRef<ViewState | null>(null);
  const fullscreenFitViewRef = useRef<ViewState | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; nodeId?: string; edgeId?: string } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const ctxReturnFocusRef = useRef<HTMLElement | null>(null);
  const [remoteUpdated, setRemoteUpdated] = useState(false);
  const [pushingNotes, setPushingNotes] = useState(false);

  const [selNodes, setSelNodes] = useState<string[]>([]);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [edgeLabelDraft, setEdgeLabelDraft] = useState('');
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const edgeEditorRef = useRef<HTMLInputElement | null>(null);
  const [altDraft, setAltDraft] = useState('');
  const [imageReadBusy, setImageReadBusy] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const dragCounterRef = useRef(0);
  const imageDropRunningRef = useRef(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  // Primary (first) selected node — most UI reads only the head of the set.
  const selNode = selNodes[0] ?? null;
  const [editing, setEditing] = useState<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const addFabRef = useRef<HTMLButtonElement>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [addSectionOpen, setAddSectionOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [minimapOpen, setMinimapOpen] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const minimapPointerRef = useRef<number | null>(null);
  const [confirmDelSection, setConfirmDelSection] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setEdgeLabelDraft(doc?.edges.find((edge) => edge.id === selEdge)?.label ?? '');
  }, [doc?.edges, selEdge]);
  useEffect(() => {
    if (editingEdgeId) edgeEditorRef.current?.focus();
  }, [editingEdgeId]);
  useEffect(() => {
    if (!selEdge && editingEdgeId) setEditingEdgeId(null);
  }, [selEdge, editingEdgeId]);
  useEffect(() => {
    setAltDraft(doc?.nodes.find((node) => node.id === selNode)?.alt ?? '');
  }, [selNode]);
  /** Cascade counter so rapid adds never stack new nodes on the viewport center. */
  const addSeqRef = useRef(0);

  const [view, setView] = useState<ViewState>({ x: 40, y: 40, z: 1 });
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setCanvasSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const docRef = useRef<ProjectCanvas | null>(null);
  const viewRef = useRef<ViewState>(view);
  const slugRef = useRef<string>(slug);
  const saveTimer = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  /** Monotonic id of the last canvas document we saved ourselves — echoes of
   *  our own PUT through the sync room must not trigger a refetch. */
  const lastLocalSaveRef = useRef<{ key: string; at: number } | null>(null);
  /** Debounce timer for remote-change refetches. */
  const remoteFetchTimer = useRef<number | null>(null);
  /** The exact doc snapshot (stringified) our last commit was diffed against.
   *  Never cleared — undo/redo/drag commits re-diff from it, so concurrent
   *  remote ops that only touch OTHER nodes are still carried along. */
  const baseDocRef = useRef<string | null>(null);
  /** Pending ops queue + in-flight flag (serialized POSTs, order preserved). */
  const opsQueueRef = useRef<CanvasOp[]>([]);
  const opsSendingRef = useRef(false);
  const opsRetryTimer = useRef<number | null>(null);
  /** True while the board view is mounted — guards post-unmount refetches. */
  const syncAliveRef = useRef(false);
  /** Live-sync: true once a server document is available as the differential base.
   *  Kept as a ref (not state) so drag/undo handlers always read the CURRENT
   *  transport instead of a stale closure value. */
  const liveOpsRef = useRef(false);
  const viewSaveTimer = useRef<number | null>(null);
  const histRef = useRef<string[]>([]);
  const redoRef = useRef<string[]>([]);
  const editPreRef = useRef<{ id: string; text: string } | null>(null);
  const justAddedRef = useRef<string | null>(null);
  const placeholderClickAtRef = useRef(0);
  /** Typing streams without history spam: one snapshot on the first keystroke. */
  const editHistPushedRef = useRef(false);
  const growRafRef = useRef<number | null>(null);
  const refocusRafRef = useRef<number | null>(null);
  /** Last arrow-nudge timestamp — a burst of nudges collapses into one undo step. */
  const nudgeAtRef = useRef(0);
  /** Live end-point of the connect rubber line (world coords). */
  const connectEndRef = useRef<{ x: number; y: number } | null>(null);
  const pointerFrameRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const wheelFrameRef = useRef<number | null>(null);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const pendingWheelRef = useRef<{
    mode: 'pan' | 'zoom';
    deltaX: number;
    deltaY: number;
    clientX: number;
    clientY: number;
    sensitivity: number;
  } | null>(null);
  const dragRef = useRef<null | {
    kind: 'node' | 'pan' | 'resize' | 'marquee';
    ids?: string[];
    elements?: HTMLElement[];
    /** World positions of every dragged node at drag start. */
    startPos?: Record<string, { x: number; y: number }>;
    resize?: { id: string; w: number; h: number; pre: string };
    /** Marquee rubber-band end point (world coords). */
    endX?: number;
    endY?: number;
    cX: number;
    cY: number;
    startX: number;
    startY: number;
    /** Container rect cached ONCE at drag start — per-move getBoundingClientRect
     *  forces layout and desyncs against zoom-induced reflows. */
    rect?: { left: number; top: number };
    /** Pressed on a node while connect mode was armed: if the pointer moves
     *  this becomes a normal node drag; a click still completes the edge. */
    connectDown?: boolean;
    /** True once a real movement (beyond the click threshold) happened. */
    moved?: boolean;
    /** Pre-drag document snapshot — only appended to history if we moved. */
    pre?: string;
  }>(null);

  useEffect(() => () => {
    if (pointerFrameRef.current !== null) cancelAnimationFrame(pointerFrameRef.current);
  }, []);

  // ── load ─────────────────────────────────────────────────────
  useEffect(() => {
    slugRef.current = slug;
    let cancelled = false;
    (async () => {
      try {
        const d = await getProjectCanvas(slug);
        if (cancelled) return;
        docRef.current = d;
        baseDocRef.current = JSON.stringify(d);
        liveOpsRef.current = true;
        setDoc(d);
        setLoadError(null);
      } catch (err: any) {
        if (!cancelled) setLoadError(err.message || 'Failed to load canvas');
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    // Restore the persisted camera for THIS project (per-slug key).
    try {
      const raw = localStorage.getItem(`wsd.canvas.view.${slug}`);
      if (raw) {
        const v = JSON.parse(raw) as Partial<ViewState>;
        if (v && typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number') {
          const next: ViewState = {
            x: clamp(v.x, -100_000, 100_000),
            y: clamp(v.y, -100_000, 100_000),
            z: clamp(v.z, MIN_Z, MAX_Z),
          };
          viewRef.current = next;
          setView(next);
        }
      }
    } catch { /* junk view — keep default */ }
    return () => {
      cancelled = true;
    };
  }, [slug]);

  // ── live sync (WebSocket) ────────────────────────────────
  // Differential protocol: every local commit is diffed against baseDocRef
  // and POSTed as a small op batch; the server applies it atomically and
  // mirrors the ops to the room, and remote batches merge locally without a
  // refetch. Whole-doc PUTs (agents, imports) still fall back to the refetch
  // nudge — surfaced as a banner when a local edit is pending. Own echoes are
  // applied (`by` is the shared user id; idempotent via baseDocRef co-update).
  // The same room also carries the presence roster and peer cursors.
  syncAliveRef.current = true;

  const refetchRemote = () => {
    if (!syncAliveRef.current) return;
    if (dirtyRef.current) { setRemoteUpdated(true); return; }
    getProjectCanvas(slugRef.current)
      .then((d) => {
        if (!syncAliveRef.current) return;
        if (dirtyRef.current) { setRemoteUpdated(true); return; }
        docRef.current = d;
        setDoc(d);
        baseDocRef.current = JSON.stringify(d);
        setLoadError(null);
        setRemoteUpdated(false);
      })
      .catch(() => { /* transient — the next nudge retries */ });
  };

    const scheduleRefetch = () => {
      if (remoteFetchTimer.current !== null) window.clearTimeout(remoteFetchTimer.current);
      remoteFetchTimer.current = window.setTimeout(() => {
        remoteFetchTimer.current = null;
        refetchRemote();
      }, 500);
    };

  const ingestRemoteOps = (ops: CanvasOp[], _by?: string) => {
    // No user-id echo drop: the sender already applied locally, but another
    // tab of the same user (same JWT id) must still receive the op. Applying
    // an already-applied batch is idempotent (applyRemoteOps guards) and does
    // not schedule a save, so the redundant re-render on the sender is harmless.
    const cur = docRef.current;
    if (!cur) return;
    const merged = applyRemoteOps(cur, ops);
    docRef.current = merged;
    const base = baseDocRef.current ? (JSON.parse(baseDocRef.current) as ProjectCanvas) : cur;
    baseDocRef.current = JSON.stringify(applyRemoteOps(base, ops));
    setDoc(merged);
    setRemoteUpdated(false);
  };

  // Presence + cursors ride the same canvas room socket; the callbacks above
  // are forwarded verbatim, so sync and presence share one connection.
  const { peers, cursors, sendCursor } = useCanvasCursors(slug, {
    onOps: ingestRemoteOps,
    onNudge: (info) => {
      // Whole-doc fallback (agent aggregation, snapshot import) → refetch,
      // after dropping our own PUT echo by its save key.
      const key = `${slug}|${info.updatedAt ?? ''}`;
      if (lastLocalSaveRef.current && lastLocalSaveRef.current.key === key) {
        lastLocalSaveRef.current = null;
        return;
      }
      scheduleRefetch();
    },
  });

  useEffect(() => {
    return () => {
      syncAliveRef.current = false;
      if (remoteFetchTimer.current !== null) {
        window.clearTimeout(remoteFetchTimer.current);
        remoteFetchTimer.current = null;
      }
      if (opsRetryTimer.current !== null) {
        window.clearTimeout(opsRetryTimer.current);
        opsRetryTimer.current = null;
      }
      if (growRafRef.current !== null) {
        cancelAnimationFrame(growRafRef.current);
        growRafRef.current = null;
      }
      if (refocusRafRef.current !== null) {
        cancelAnimationFrame(refocusRafRef.current);
        refocusRafRef.current = null;
      }
    };
  }, []);

  // ── autosave ─────────────────────────────────────────────────
  /** Serialize POST /canvas/ops: one batch in flight, order preserved. */
  const flushOps = () => {
    if (opsSendingRef.current) return;
    const batch = opsQueueRef.current.splice(0, CANVAS_OPS_BATCH_SIZE);
    if (!batch.length) return;
    opsSendingRef.current = true;
    sendProjectCanvasOps(slugRef.current, batch)
      .then(() => {
        opsSendingRef.current = false;
        setSaveError(null);
        // Edits made while this batch was in flight go out next.
        if (opsQueueRef.current.length) flushOps();
        else if (!dirtyRef.current) setSaveState('saved');
      })
      .catch(() => {
        opsSendingRef.current = false;
        // Re-queue at the FRONT: the batch never landed server-side, so it
        // must stay ahead of anything queued after it (order preservation).
        opsQueueRef.current = [...batch, ...opsQueueRef.current];
        setSaveError(t('canvas.opsSendFailed'));
        if (opsRetryTimer.current === null) {
          opsRetryTimer.current = window.setTimeout(() => {
            opsRetryTimer.current = null;
            flushOps();
          }, 8000);
        }
      });
  };

  /** Diff the current doc against the last-sent base and queue the delta. */
  const queueOps = () => {
    const cur = docRef.current;
    if (!cur) return;
    const base = baseDocRef.current ? (JSON.parse(baseDocRef.current) as ProjectCanvas) : { version: 1 as const, nodes: [], edges: [], updatedAt: null };
    const ops = diffDocs(base, cur);
    baseDocRef.current = JSON.stringify(cur);
    if (ops.length) {
      opsQueueRef.current = [...opsQueueRef.current, ...ops];
    }
  };

  const flushSave = () => {
    saveTimer.current = null;
    const d = docRef.current;
    if (!d || !dirtyRef.current) return;
    dirtyRef.current = false;
    setSaveState('saving');
    if (!liveOpsRef.current) {
      opsQueueRef.current = [];
      // Legacy whole-document path (also the first-save snapshot upload).
      saveProjectCanvas(slugRef.current, d)
        .then((saved) => {
          // Remember this save so the sync-room echo of our own PUT is ignored
          // (the response carries the authoritative server-side updatedAt).
          lastLocalSaveRef.current = { key: `${slugRef.current}|${saved?.updatedAt ?? ''}`, at: Date.now() };
          baseDocRef.current = JSON.stringify(d);
          if (docRef.current === d) {
            setSaveState('saved');
            setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
            setSaveError(null);
          }
        })
        .catch((err: any) => {
          dirtyRef.current = true;
          setSaveState('dirty');
          setSaveError(err.message || 'Save failed');
          // Slow auto-retry so a hiccup (laptop sleep, blip) self-heals even
          // if the user never touches the board again.
          if (saveTimer.current === null) saveTimer.current = window.setTimeout(flushSave, 8000);
        });
      return;
    }
    queueOps();
    flushOps();
    // Optimistic UI: the op batch is authoritative now (failure re-queues it).
    setSaveState('saved');
    setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  };

  const scheduleSave = () => {
    if (readOnly) return;
    dirtyRef.current = true;
    setSaveState('dirty');
    if (saveTimer.current === null) saveTimer.current = window.setTimeout(flushSave, 900);
  };

  // Flush a pending save on unmount (tab switches) — re-registered on slug
  // changes so a switch between projects always writes to the right store.
  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
        flushSave();
      }
    };
  }, [slug]);

  // ── notices auto-dismiss ─────────────────────────────────────
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(t);
  }, [notice]);

  // ── mutations ────────────────────────────────────────────────
  const pushHistory = () => {
    const d = docRef.current;
    if (!d) return;
    histRef.current = [...histRef.current.slice(-(HISTORY_DEPTH - 1)), JSON.stringify(d)];
    setCanUndo(true);
  };

  const mutate = (fn: (d: ProjectCanvas) => ProjectCanvas, withHistory = true) => {
    const d = docRef.current;
    if (!d || readOnly) return;
    if (withHistory) pushHistory();
    if (redoRef.current.length) {
      redoRef.current = [];
      setCanRedo(false);
    }
    const next = fn(d);
    docRef.current = next;
    setDoc(next);
    scheduleSave();
  };

  const undo = () => {
    const prev = histRef.current.pop();
    if (prev === undefined) return;
    const cur = docRef.current;
    if (cur) redoRef.current = [...redoRef.current, JSON.stringify(cur)];
    setCanUndo(histRef.current.length > 0);
    setCanRedo(true);
    if (cur) {
      const next = JSON.parse(prev) as ProjectCanvas;
      docRef.current = next;
      setDoc(next);
      dirtyRef.current = true;
      scheduleSave();
    }
  };

  const redo = () => {
    const nxt = redoRef.current.pop();
    if (nxt === undefined) return;
    const cur = docRef.current;
    if (cur) histRef.current = [...histRef.current, JSON.stringify(cur)];
    setCanUndo(true);
    setCanRedo(redoRef.current.length > 0);
    if (cur) {
      const next = JSON.parse(nxt) as ProjectCanvas;
      docRef.current = next;
      setDoc(next);
      dirtyRef.current = true;
      scheduleSave();
    }
  };

  /** In-memory clipboard: nodes + internal edges between them. */
  const copyRef = useRef<{ nodes: CanvasNode[]; edges: CanvasEdge[] } | null>(null);
  const pasteCountRef = useRef(0);

  /** Return only the edges whose both endpoints are in `nodeIds`. */
  const internalEdges = (nodeIds: string[]): CanvasEdge[] => {
    const d = docRef.current;
    if (!d) return [];
    const set = new Set(nodeIds);
    return d.edges.filter((e) => set.has(e.from) && set.has(e.to));
  };

  const duplicateSelected = () => {
    if (!selNodes.length || readOnly) return;
    const d = docRef.current;
    if (!d) return;
    const maxNew = MAX_NODES - d.nodes.length;
    if (maxNew <= 0) { setNotice(t('canvas.noticeLimitNodes', { max: MAX_NODES })); return; }
    const budget = Math.min(selNodes.length, maxNew);
    let imageRoom = CANVAS_MAX_IMAGES - d.nodes.filter((n) => n.type === 'image').length;
    const src = selNodes.slice(0, budget).map((id) => d.nodes.find((n) => n.id === id)).filter((n): n is CanvasNode => Boolean(n)).filter((n) => {
      if (n.type !== 'image') return true;
      if (imageRoom <= 0) return false;
      imageRoom -= 1;
      return true;
    }) as CanvasNode[];
    if (!src.length) return;
    // Map old id → new id so internal edges can be re-wired.
    const idMap: Record<string, string> = {};
    for (const s of src) idMap[s.id] = freshId('n');
    const nodes: CanvasNode[] = src.map((s) => ({
      ...s,
      id: idMap[s.id],
      x: s.x + 24,
      y: s.y + 24,
      ...(s.parent && idMap[s.parent] ? { parent: idMap[s.parent] } : {}),
    }));
    // Duplicate any internal edges between the selected nodes.
    const srcIds = src.map((n) => n.id);
    const newEdges: CanvasEdge[] = internalEdges(srcIds).map((e) => ({
      id: freshId('e'),
      from: idMap[e.from],
      to: idMap[e.to],
      ...(e.label ? { label: e.label } : {}),
    }));
    const newIds = nodes.map((n) => n.id);
    mutate((prev) => ({
      ...prev,
      nodes: [...prev.nodes, ...nodes],
      edges: [...prev.edges, ...newEdges],
    }));
    setSelNodes(newIds);
    pasteCountRef.current = 0;
  };

  const copySelected = () => {
    if (!selNodes.length) return;
    const d = docRef.current;
    if (!d) return;
    const nodes = selNodes.map((id) => d.nodes.find((n) => n.id === id)).filter(Boolean) as CanvasNode[];
    const edges = internalEdges(selNodes);
    copyRef.current = { nodes, edges };
    // Write a portable JSON to the system clipboard so the user can paste
    // across tabs or after a page refresh.
    try {
      navigator.clipboard.writeText(JSON.stringify({ nodes, edges }));
    } catch { /* best-effort — in-memory ref still works */ }
    pasteCountRef.current = 0;
    setNotice(t('canvas.noticeCopied', { n: nodes.length }));
  };

  /** Core paste logic — shared by the keyboard shortcut and context menu. */
  const doPaste = (payload: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
    if (readOnly) return;
    const d = docRef.current;
    if (!d) return;
    const { nodes, edges } = payload;
    if (!nodes.length) return;
    const maxNew = MAX_NODES - d.nodes.length;
    if (maxNew <= 0) { setNotice(t('canvas.noticeLimitNodes', { max: MAX_NODES })); return; }
    const budget = Math.min(nodes.length, maxNew);
    if (budget < nodes.length) setNotice(t('canvas.noticePasteCapped', { n: budget, total: nodes.length }));
    let imageRoom = CANVAS_MAX_IMAGES - d.nodes.filter((n) => n.type === 'image').length;
    let imageDropped = false;
    const pasted = nodes.slice(0, budget).filter((n) => {
      if (n.type !== 'image') return true;
      if (imageRoom <= 0) { imageDropped = true; return false; }
      imageRoom -= 1;
      return true;
    });
    if (imageDropped) setNotice(t('canvas.noticeImageCap', { max: CANVAS_MAX_IMAGES }));
    const off = 24 + pasteCountRef.current * 20;
    pasteCountRef.current += 1;
    const idMap: Record<string, string> = {};
    for (const n of pasted) idMap[n.id] = freshId('n');
    const newNodes: CanvasNode[] = pasted.map((n) => {
      const { parent: _oldParent, ...rest } = n;
      return {
        ...rest,
        id: idMap[n.id],
        x: n.x + off,
        y: n.y + off,
        ...(n.parent && idMap[n.parent] ? { parent: idMap[n.parent] } : {}),
      };
    });
    const newEdges: CanvasEdge[] = edges
      .filter((e) => idMap[e.from] && idMap[e.to])
      .map((e) => ({ id: freshId('e'), from: idMap[e.from], to: idMap[e.to], ...(e.label ? { label: e.label } : {}) }));
    mutate((prev) => ({
      ...prev,
      nodes: [...prev.nodes, ...newNodes],
      edges: [...prev.edges, ...newEdges],
    }));
    setSelNodes(newNodes.map((n) => n.id));
  };

  const pasteFromClipboard = async () => {
    if (readOnly) return;
    // Try the system clipboard first so paste works across tabs / after refresh.
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const parsed = JSON.parse(text);
        // Accept both the new {nodes, edges} shape and the legacy nodes-only
        // array — ALWAYS through the sanitizer: clipboard content is untrusted
        // input (wrong sizes/text lengths would poison the local doc).
        if (Array.isArray(parsed)) {
          doPaste(sanitizeClipboardPayload(parsed, []));
          return;
        }
        if (Array.isArray(parsed?.nodes)) {
          doPaste(sanitizeClipboardPayload(parsed.nodes, parsed.edges ?? []));
          return;
        }
      }
    } catch { /* fall through to in-memory ref */ }
    // Fallback: use the in-memory ref (same tab, still valid).
    if (copyRef.current) doPaste(copyRef.current);
  };

  const patchNode = (id: string, patch: Partial<CanvasNode>, withHistory = true) => {
    mutate(
      (d) => ({ ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }),
      withHistory
    );
  };

  const patchSelectedText = (patch: Pick<CanvasNode, 'fontSize' | 'textAlign'>) => {
    const ids = new Set(selNodes);
    const current = docRef.current;
    if (!current || !ids.size) return;
    const applyTo = (node: CanvasNode): CanvasNode => {
      if (node.type === 'image') return node;
      if (node.type === 'frame') {
        return { ...node, ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}) };
      }
      if (node.type === 'shape') {
        return {
          ...node,
          ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {}),
          ...(patch.textAlign !== undefined ? { align: patch.textAlign } : {}),
        };
      }
      return { ...node, ...patch };
    };
    const changesSelection = current.nodes.some((node) => {
      if (!ids.has(node.id)) return false;
      const next = applyTo(node);
      return next.fontSize !== node.fontSize || next.textAlign !== node.textAlign || next.align !== node.align;
    });
    if (!changesSelection) return;
    mutate((d) => ({
      ...d,
      nodes: d.nodes.map((node) => (ids.has(node.id) ? applyTo(node) : node)),
    }));
  };

  const setColor = (nodeId: string, color: CanvasColor) => patchNode(nodeId, { color });

  const patchSelectedColor = (color: CanvasColor) => {
    const ids = new Set(selNodes);
    const current = docRef.current;
    if (!current || !ids.size) return;
    if (!current.nodes.some((n) => ids.has(n.id) && n.type !== 'image' && n.type !== 'text' && n.color !== color)) return;
    mutate((d) => ({
      ...d,
      nodes: d.nodes.map((n) => (ids.has(n.id) && n.type !== 'image' && n.type !== 'text' ? { ...n, color } : n)),
    }));
  };

  const patchSelectedSection = (section: string | undefined) => {
    const ids = new Set(selNodes);
    const current = docRef.current;
    if (!current || !ids.size) return;
    if (!current.nodes.some((n) => ids.has(n.id) && n.section !== section)) return;
    mutate((d) => ({
      ...d,
      nodes: d.nodes.map((n) => (ids.has(n.id) ? { ...n, section } : n)),
    }));
  };

  const addNode = (type: CanvasNodeType, atWorld?: { x: number; y: number }, shapeKind?: CanvasShapeKind) => {
    if (type === 'image') return;
    if (docRef.current && docRef.current.nodes.length >= MAX_NODES) {
      setNotice(t('canvas.noticeLimitNodes', { max: MAX_NODES }));
      return;
    }
    const el = containerRef.current;
    const r = el?.getBoundingClientRect();
    const cx = atWorld ? atWorld.x : r ? (r.width / 2 - viewRef.current.x) / viewRef.current.z : 60;
    const cy = atWorld ? atWorld.y : r ? (r.height / 2 - viewRef.current.y) / viewRef.current.z : 60;
    // Cascade successive adds in a visible fan (large steps relative to the
    // 220×100 node) so rapid FAB/N/C creates never stack at the exact center.
    const seq = atWorld ? 0 : addSeqRef.current++;
    const offX = atWorld ? 0 : (seq % 4) * 90;
    const offY = atWorld ? 0 : Math.floor(seq / 4) * 90;
    const id = freshId('n');
    const dims = type === 'text' ? { w: 260, h: 60 } : type === 'shape' ? (SHAPE_DIMS[shapeKind ?? 'rect'] ?? { w: 160, h: 120 }) : type === 'frame' ? { w: 420, h: 280 } : { w: 220, h: type === 'card' ? 120 : 100 };
    const base: CanvasNode = {
      id,
      type,
      text: '',
      x: cx - dims.w / 2 + offX,
      y: cy - dims.h / 2 + offY,
      w: dims.w,
      h: dims.h,
      color: type === 'card' ? 'blue' : 'yellow',
    };
    const node: CanvasNode =
      type === 'shape'
        ? { ...base, shape: shapeKind ?? 'rect', align: 'center' }
        : type === 'frame'
          ? base
          : type === 'text'
            ? { ...base, fontSize: 18 }
            : { ...base, done: false };
    mutate((d) => ({ ...d, nodes: [...d.nodes, node] }));
    setSelNodes([id]);
    setSelEdge(null);
    editPreRef.current = { id, text: '' };
    editHistPushedRef.current = false;
    justAddedRef.current = id;
    setEditing(id);
    setMenuOpen(false);
    if (type === 'shape') {
      const shapeKey = SHAPE_KINDS.find((s) => s.kind === node.shape)?.labelKey ?? 'canvas.addShape';
      setNotice(t('canvas.statusShapeAdded', { shape: t(shapeKey) }));
    } else if (type === 'frame') setNotice(t('canvas.statusFrameAdded'));
    else if (type === 'text') setNotice(t('canvas.statusTextAdded'));
  };

  const focusAltInput = () => {
    requestAnimationFrame(() => document.getElementById('cn-alt-input')?.focus());
  };

  const createImageNode = (src: string, naturalW: number, naturalH: number, atWorld?: { x: number; y: number }, cascadeIndex = 0, opts?: { quiet?: boolean }) => {
    const d = docRef.current;
    if (!d || d.nodes.length >= MAX_NODES) {
      if (d) setNotice(t('canvas.noticeLimitNodes', { max: MAX_NODES }));
      return false;
    }
    const el = containerRef.current;
    const r = el?.getBoundingClientRect();
    const cx = atWorld ? atWorld.x : r ? (r.width / 2 - viewRef.current.x) / viewRef.current.z : 60;
    const cy = atWorld ? atWorld.y : r ? (r.height / 2 - viewRef.current.y) / viewRef.current.z : 60;
    const seq = atWorld ? 0 : addSeqRef.current++;
    const offX = atWorld ? cascadeIndex * 28 : (seq % 4) * 90;
    const offY = atWorld ? cascadeIndex * 28 : Math.floor(seq / 4) * 90;
    const nw = naturalW > 0 ? naturalW : 240;
    const nh = naturalH > 0 ? naturalH : 160;
    const scale = Math.min(1, 240 / nw, 160 / nh);
    const w = Math.max(60, Math.round(nw * scale));
    const h = Math.max(60, Math.round(nh * scale));
    const id = freshId('n');
    const node: CanvasNode = { id, type: 'image', src, x: cx - w / 2 + offX, y: cy - h / 2 + offY, w, h };
    mutate((prev) => ({ ...prev, nodes: [...prev.nodes, node] }));
    setSelNodes([id]);
    setSelEdge(null);
    if (!opts?.quiet) {
      focusAltInput();
      setNotice(t('canvas.statusImageAdded'));
    }
    return true;
  };

  const readImageFile = (file: File): Promise<{ dataUrl: string; naturalW: number; naturalH: number } | { error: string }> =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.onerror = () => resolve({ error: t('canvas.noticeImageType') });
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!dataUrl || dataUrl.length > CANVAS_IMAGE_MAX_DATA_URL_LEN) {
          resolve({ error: t('canvas.noticeImageTooLarge', { max: fmtBytes(CANVAS_IMAGE_MAX_BYTES) }) });
          return;
        }
        const probe = new Image();
        probe.onload = () => resolve({ dataUrl, naturalW: probe.naturalWidth, naturalH: probe.naturalHeight });
        probe.onerror = () => resolve({ error: t('canvas.noticeImageType') });
        probe.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });

  const onImagePicked = async (e: any) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type)) { setNotice(t('canvas.noticeImageType')); return; }
    if (file.size > CANVAS_IMAGE_MAX_BYTES) { setNotice(t('canvas.noticeImageTooLarge', { max: fmtBytes(CANVAS_IMAGE_MAX_BYTES) })); return; }
    const d = docRef.current;
    if (d && d.nodes.filter((n) => n.type === 'image').length >= CANVAS_MAX_IMAGES) {
      setNotice(t('canvas.noticeImageCap', { max: CANVAS_MAX_IMAGES }));
      return;
    }
    setImageReadBusy(true);
    const res = await readImageFile(file);
    setImageReadBusy(false);
    if ('error' in res) { setNotice(res.error); return; }
    createImageNode(res.dataUrl, res.naturalW, res.naturalH);
  };

  const dropHasFiles = (e: any) => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types as ArrayLike<string>).includes('Files');
  };

  const onBoardDragEnter = (e: any) => {
    if (readOnly || !dropHasFiles(e)) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setDropActive(true);
  };

  const onBoardDragOver = (e: any) => {
    if (readOnly || !dropHasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  };

  const onBoardDragLeave = (e: any) => {
    if (readOnly || !dropHasFiles(e)) return;
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setDropActive(false);
  };

  const onBoardDrop = (e: any) => {
    dragCounterRef.current = 0;
    setDropActive(false);
    if (readOnly || !dropHasFiles(e)) return;
    e.preventDefault();
    void handleImageDrop(e);
  };

  const handleImageDrop = async (e: any) => {
    const files = Array.from(e.dataTransfer?.files ?? []) as File[];
    if (!files.length) return;
    if (imageDropRunningRef.current) return;
    imageDropRunningRef.current = true;
    const atWorld = worldFromClient(e.clientX, e.clientY);
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    let landed = 0;
    let batchNotice: string | null = null;
    setImageReadBusy(true);
    try {
      for (const file of files) {
        if (!file.type.startsWith('image/')) { batchNotice = t('canvas.noticeImageType'); continue; }
        if (!allowed.includes(file.type)) { batchNotice = t('canvas.noticeImageType'); continue; }
        if (file.size > CANVAS_IMAGE_MAX_BYTES) { batchNotice = t('canvas.noticeImageTooLarge', { max: fmtBytes(CANVAS_IMAGE_MAX_BYTES) }); continue; }
        const d = docRef.current;
        if (d && d.nodes.filter((n) => n.type === 'image').length >= CANVAS_MAX_IMAGES) {
          batchNotice = t('canvas.noticeImageCap', { max: CANVAS_MAX_IMAGES });
          break;
        }
        const res = await readImageFile(file);
        if ('error' in res) { batchNotice = res.error; continue; }
        const d2 = docRef.current;
        if (d2 && d2.nodes.filter((n) => n.type === 'image').length >= CANVAS_MAX_IMAGES) {
          batchNotice = t('canvas.noticeImageCap', { max: CANVAS_MAX_IMAGES });
          break;
        }
        if (createImageNode(res.dataUrl, res.naturalW, res.naturalH, atWorld, landed, { quiet: true })) landed += 1;
        else {
          batchNotice = t('canvas.noticeLimitNodes', { max: MAX_NODES });
          break;
        }
      }
    } finally {
      imageDropRunningRef.current = false;
      setImageReadBusy(false);
    }
    if (batchNotice) setNotice(batchNotice);
    else if (landed > 0) {
      setNotice(t('canvas.statusImageAdded'));
      focusAltInput();
    }
  };

  const pickImage = () => {
    setMenuOpen(false);
    imageInputRef.current?.click();
  };

  const commitAlt = () => {
    if (!selNode) return;
    const node = docRef.current?.nodes.find((n) => n.id === selNode);
    if (!node || node.type !== 'image') return;
    const alt = altDraft.slice(0, CANVAS_IMAGE_ALT_MAX);
    if ((node.alt ?? '') === alt) return;
    patchNode(node.id, { alt });
  };

  const addEdge = (from: string, to: string) => {
    const d = docRef.current;
    if (!d) return;
    if (d.edges.length >= MAX_EDGES) {
      setNotice(t('canvas.noticeLimitEdges', { max: MAX_EDGES }));
      return;
    }
    // One arrow per direction — a duplicate connect attempt is a no-op with
    // feedback instead of a stacked invisible edge.
    if (d.edges.some((e) => e.from === from && e.to === to)) {
      setNotice(t('canvas.noticeEdgeExists'));
      return;
    }
    mutate((d) => ({ ...d, edges: [...d.edges, { id: freshId('e'), from, to }] }));
  };

  // ── sections (swimlanes) ────────────────────────────────────
  const MAX_SECTIONS = 12;
  const addSection = (name: string) => {
    const cur = docRef.current;
    if (cur && (cur.sections?.length ?? 0) >= MAX_SECTIONS) {
      setNotice(t('canvas.noticeLimitSections', { max: MAX_SECTIONS }));
      return;
    }
    const sec: CanvasSection = { id: freshId('s'), name: name.slice(0, 80) || 'Section', color: 'blue' };
    mutate((d) => ({ ...d, sections: [...(d.sections ?? []), sec] }));
    setAddSectionOpen(false);
  };
  const removeSection = (id: string) => {
    mutate((d) => ({
      ...d,
      sections: (d.sections ?? []).filter((s) => s.id !== id),
      nodes: d.nodes.map((n) => (n.section === id ? { ...n, section: undefined } : n)),
    }));
  };
  const toggleSection = (id: string) =>
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const setNodeSection = (nodeId: string, section: string | undefined) =>
    patchNode(nodeId, { section });

  // ── fullscreen ──────────────────────────────────────────────
  const toggleFullscreen = () => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      wrap.requestFullscreen().catch(() => {});
    }
  };

  // ── right-click context menu ────────────────────────────────
  const openCtxMenu = (e: any) => {
    const t = e.target as Element;
    const nodeEl = t.closest?.('.cn-node') as HTMLElement | null;
    const edgeEl = t.closest?.('.cn-edge') as HTMLElement | null;
    if (nodeEl) {
      const id = nodeEl.dataset.id ?? '';
      setSelNodes((prev) => (prev.includes(id) ? prev : [id]));
      setSelEdge(null);
    }
    ctxReturnFocusRef.current = (nodeEl ?? containerRef.current) as HTMLElement | null;
    setCtxMenu({ x: e.clientX, y: e.clientY, nodeId: nodeEl?.dataset.id ?? undefined, edgeId: edgeEl?.dataset.id ?? undefined });
  };
  const closeCtxMenu = (restoreFocus = false) => {
    setCtxMenu(null);
    if (restoreFocus) requestAnimationFrame(() => {
      const target = ctxReturnFocusRef.current;
      (target?.isConnected ? target : containerRef.current)?.focus();
    });
  };

  useEffect(() => {
    const onFs = () => {
      const entering = !!document.fullscreenElement;
      setIsFullscreen(entering);
      if (entering) {
        fullscreenSavedViewRef.current = viewRef.current;
        requestAnimationFrame(() => {
          if (!document.fullscreenElement) return;
          fitView();
          fullscreenFitViewRef.current = viewRef.current;
        });
        return;
      }
      const saved = fullscreenSavedViewRef.current;
      const fitted = fullscreenFitViewRef.current;
      const current = viewRef.current;
      if (saved && fitted && current.x === fitted.x && current.y === fitted.y && current.z === fitted.z) {
        setViewState(saved);
      }
      fullscreenSavedViewRef.current = null;
      fullscreenFitViewRef.current = null;
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useLayoutEffect(() => {
    if (!ctxMenu) return;
    const el = ctxMenuRef.current;
    if (!el) return;
    const margin = 8;
    // Constrain to the real viewport before measuring: the menu's content can
    // be taller than the screen (node menu + shape-kind group), so cap it to
    // the available space first, then measure the clamped box and keep every
    // item on-screen wherever the menu was opened.
    const availH = window.innerHeight - margin * 2;
    const availW = window.innerWidth - margin * 2;
    el.style.maxHeight = `${availH}px`;
    el.style.maxWidth = `${availW}px`;
    const { width, height } = el.getBoundingClientRect();
    // Prefer opening below/right of the cursor; flip when there is no room,
    // then clamp so the box is always fully inside the viewport.
    let left = ctxMenu.x;
    let top = ctxMenu.y;
    if (left + width > window.innerWidth - margin) {
      const flipped = ctxMenu.x - width;
      left = flipped >= margin ? flipped : window.innerWidth - margin - width;
    }
    if (top + height > window.innerHeight - margin) {
      const flipped = ctxMenu.y - height;
      top = flipped >= margin ? flipped : window.innerHeight - margin - height;
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [ctxMenu]);

  useEffect(() => {
    if (!ctxMenu) return;
    const menuEl = ctxMenuRef.current;
    const menuItems = () => Array.from(menuEl?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    (menuItems()[0] ?? menuEl?.querySelector<HTMLElement>('button, select'))?.focus();
    const onDown = (e: any) => {
      if ((e.target as Element).closest?.('.cn-ctx')) return;
      closeCtxMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeCtxMenu(true);
        return;
      }
      if (!menuEl?.contains(e.target as Node) || (e.target as HTMLElement).getAttribute('role') !== 'menuitem') return;
      const items = menuItems();
      if (!items.length) return;
      const idx = items.indexOf(e.target as HTMLElement);
      let next = idx;
      if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % items.length;
      else if (e.key === 'ArrowUp') next = idx <= 0 ? items.length - 1 : idx - 1;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else return;
      e.preventDefault();
      e.stopPropagation();
      items[next]?.focus();
    };
    const onScroll = () => closeCtxMenu();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onScroll);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [ctxMenu]);

  useEffect(() => {
    if (!menuOpen) return;
    addMenuRef.current?.querySelector<HTMLElement>('.cn-add-item')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
        addFabRef.current?.focus();
        return;
      }
      const target = e.target as HTMLElement | null;
      const items = Array.from(addMenuRef.current?.querySelectorAll<HTMLElement>('.cn-add-item') ?? []);
      if (!target || !items.includes(target)) return;
      const idx = items.indexOf(target);
      let next = idx;
      if (e.key === 'ArrowDown') next = (idx + 1) % items.length;
      else if (e.key === 'ArrowUp') next = idx <= 0 ? items.length - 1 : idx - 1;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else return;
      e.preventDefault();
      e.stopPropagation();
      items[next]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  // A window blur can swallow the Space keyup — never leave pan mode stuck on.
  useEffect(() => {
    const onBlur = () => {
      setSpaceHeld(false);
      // Also drop an in-flight pan so the camera doesn't keep following a
      // phantom drag after alt-tab.
      const dr = dragRef.current;
      if (dr?.kind === 'pan') dragRef.current = null;
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  const removeSelected = () => {
    if (selEdge) {
      mutate((d) => ({ ...d, edges: d.edges.filter((e) => e.id !== selEdge) }));
      setSelEdge(null);
    } else if (selNodes.length) {
      mutate((d) => {
        const keep = d.nodes.filter((n) => !selNodes.includes(n.id));
        return {
          ...d,
          nodes: keep,
          edges: d.edges.filter(
            (e) => keep.some((n) => n.id === e.from) && keep.some((n) => n.id === e.to)
          ),
        };
      });
      setSelNodes([]);
    }
  };

  const removeNode = (id: string) => {
    mutate((d) => {
      const keep = d.nodes.filter((n) => n.id !== id);
      return {
        ...d,
        nodes: keep,
        edges: d.edges.filter((e) => e.from !== id && e.to !== id),
      };
    });
    setSelNodes((prev) => prev.filter((x) => x !== id));
    setSelEdge(null);
  };

  const removeEdge = (id: string) => {
    mutate((d) => ({ ...d, edges: d.edges.filter((e) => e.id !== id) }));
    setSelEdge(null);
  };

  const commitEdgeLabel = () => {
    if (!selEdge) return;
    const edge = docRef.current?.edges.find((item) => item.id === selEdge);
    if (!edge) return;
    const label = edgeLabelDraft.trim().slice(0, CANVAS_EDGE_LABEL_MAX);
    if ((edge.label ?? '') === label) return;
    mutate((d) => ({
      ...d,
      edges: d.edges.map((item) => {
        if (item.id !== selEdge) return item;
        const updated = { ...item };
        if (label) updated.label = label;
        else delete updated.label;
        return updated;
      }),
    }));
    setNotice(t('canvas.statusEdgeLabelSaved'));
  };

  const patchEdgeLabelSize = (labelSize: number) => {
    if (!selEdge || readOnly) return;
    const edge = docRef.current?.edges.find((item) => item.id === selEdge);
    if (!edge || edge.labelSize === labelSize) return;
    mutate((d) => ({
      ...d,
      edges: d.edges.map((item) => (item.id === selEdge ? { ...item, labelSize } : item)),
    }));
  };

  const openEdgeLabelEdit = (edgeId: string) => {
    if (readOnly) return;
    const edge = docRef.current?.edges.find((item) => item.id === edgeId);
    if (!edge) return;
    setSelEdge(edgeId);
    setSelNodes([]);
    setEdgeLabelDraft(edge.label ?? '');
    setEditingEdgeId(edgeId);
  };

  const closeEdgeLabelEdit = () => {
    commitEdgeLabel();
    setEditingEdgeId(null);
  };

  const bringToFront = () => {
    if (!selNodes.length || readOnly) return;
    mutate((d) => {
      const moved = d.nodes.filter((n) => selNodes.includes(n.id));
      const rest = d.nodes.filter((n) => !selNodes.includes(n.id));
      return { ...d, nodes: [...rest, ...moved] };
    });
  };

  const sendToBack = () => {
    if (!selNodes.length || readOnly) return;
    mutate((d) => {
      const moved = d.nodes.filter((n) => selNodes.includes(n.id));
      const rest = d.nodes.filter((n) => !selNodes.includes(n.id));
      return { ...d, nodes: [...moved, ...rest] };
    });
  };

  const startResize = (id: string, e: any) => {
    const node = docRef.current?.nodes.find((n) => n.id === id);
    if (!node) return;
    // Re-assert selection so the resize handle belongs to the primary node.
    setSelNodes([id]);
    setSelEdge(null);
    dragRef.current = {
      kind: 'resize',
      resize: { id, w: node.w, h: node.h, pre: '' },
      cX: e.clientX,
      cY: e.clientY,
      startX: node.w,
      startY: node.h,
      moved: false,
    };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  // ── seed from project notes ──────────────────────────────────
  const seedFromNotes = async () => {
    try {
      const { items } = await getProjectNotes(slug);
      const budget = MAX_NODES - (docRef.current?.nodes.length || 0);
      if (budget <= 0) {
        setNotice(t('canvas.noticeLimitNodes', { max: MAX_NODES }));
        return;
      }
      const open = items.filter((n) => !n.done).slice(0, Math.min(12, budget));
      if (!open.length) {
        setNotice(t('canvas.noticeNoNotes'));
        return;
      }
      const colorByKind: Record<string, CanvasColor> = { idea: 'yellow', bug: 'red', goal: 'blue' };
      let sy = viewRef.current.y + 20;
      const nodes: CanvasNode[] = open.map((n, i) => {
        const x = viewRef.current.x + 40 + (i % 3) * 260;
        if (i % 3 === 0 && i > 0) sy += 150;
        return {
          id: freshId('n'),
          type: 'note' as const,
          text: n.text,
          x,
          y: sy,
          w: 240,
          h: 130,
          color: colorByKind[n.kind] || 'yellow',
        };
      });
      mutate((d) => ({ ...d, nodes: [...d.nodes, ...nodes] }));
      setNotice(t('canvas.noticeImported', { n: nodes.length }));
    } catch (err: any) {
      setNotice(t('canvas.noticeImportFailed', { error: err.message || '' }));
    }
  };

  // ── view helpers ─────────────────────────────────────────────
  const persistView = () => {
    if (viewSaveTimer.current !== null) return;
    viewSaveTimer.current = window.setTimeout(() => {
      viewSaveTimer.current = null;
      try {
        localStorage.setItem(`wsd.canvas.view.${slugRef.current}`, JSON.stringify(viewRef.current));
      } catch { /* private mode */ }
    }, 400);
  };

  const setViewState = (v: ViewState) => {
    viewRef.current = v;
    writeCameraTransform(v);
    setView(v);
    persistView();
  };

  const writeCameraTransform = (v: ViewState) => {
    const world = containerRef.current?.querySelector<HTMLElement>('.cn-world');
    if (world) world.style.transform = `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.z})`;
  };

  const resetZoom = () => {
    const v = viewRef.current;
    setViewState({ ...v, z: 1 });
  };

  const resetView = () => {
    setViewState({ x: 40, y: 40, z: 1 });
  };

  /** Screen (client) coords → world coords under the current camera. When a
   *  drag supplies its cached container rect, no live layout read happens
   *  (rect stays valid: pointer capture pins events to the same element). */
  const worldFromClient = (clientX: number, clientY: number, rect?: { left: number; top: number }) => {
    const r = rect ?? containerRef.current?.getBoundingClientRect();
    const { x, y, z } = viewRef.current;
    return { x: (clientX - (r?.left ?? 0) - x) / z, y: (clientY - (r?.top ?? 0) - y) / z };
  };

  // Soft grid snap applied only on release so live dragging stays free and the
  // "no full re-render during move" contract holds.
  const SNAP = 12;
  const snapCoord = (n: number) => {
    const rem = ((n % SNAP) + SNAP) % SNAP;
    return rem < SNAP / 2 ? n - rem : n + (SNAP - rem);
  };

  const zoomBy = (factor: number, anchor?: { sx: number; sy: number }) => {
    const v = viewRef.current;
    const nz = clamp(v.z * factor, MIN_Z, MAX_Z);
    const r = containerRef.current?.getBoundingClientRect();
    const sx = anchor && r ? anchor.sx - r.left : r ? r.width / 2 : 0;
    const sy = anchor && r ? anchor.sy - r.top : r ? r.height / 2 : 0;
    setViewState({
      z: nz,
      x: sx - ((sx - v.x) * nz) / v.z,
      y: sy - ((sy - v.y) * nz) / v.z,
    });
  };

  /** Fit either the whole board or (when ids given) just those nodes. */
  const fitView = (ids?: string[]) => {
    const d = docRef.current;
    const r = containerRef.current?.getBoundingClientRect();
    const list = ids?.length && d ? d.nodes.filter((n) => ids.includes(n.id)) : d?.nodes;
    if (!list || !list.length) {
      setViewState({ x: 40, y: 40, z: 1 });
      return;
    }
    const minX = Math.min(...list.map((n) => n.x));
    const minY = Math.min(...list.map((n) => n.y));
    const maxX = Math.max(...list.map((n) => n.x + n.w));
    const maxY = Math.max(...list.map((n) => n.y + n.h));
    const pad = 60;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    const z = r ? clamp(Math.min((r.width - 40) / Math.max(w, 1), (r.height - 40) / Math.max(h, 1)), MIN_Z, MAX_Z) : 1;
    setViewState({
      z,
      x: r ? (r.width / 2) - (minX + (maxX - minX) / 2) * z : 40,
      y: r ? (r.height / 2) - (minY + (maxY - minY) / 2) * z : 40,
    });
  };

  /** Enter connect mode from any trigger (toolbar / shortcut / port drag). */
  const beginConnect = (id: string) => {
    const a = docRef.current?.nodes.find((n) => n.id === id);
    connectEndRef.current = a ? { x: a.x + a.w / 2, y: a.y + a.h / 2 } : null;
    setConnectFrom(id);
  };

  // ── wheel pan / zoom (non-passive so we can preventDefault) ──
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const flushWheel = () => {
      const pending = pendingWheelRef.current;
      if (!pending) return;
      pendingWheelRef.current = null;
      if (pending.mode === 'pan') {
        const next = {
          ...viewRef.current,
          x: viewRef.current.x - pending.deltaX,
          y: viewRef.current.y - pending.deltaY,
        };
        viewRef.current = next;
        writeCameraTransform(next);
      } else {
        const v = viewRef.current;
        const rect = el.getBoundingClientRect();
        const sx = pending.clientX - rect.left;
        const sy = pending.clientY - rect.top;
        const nz = clamp(v.z * Math.exp(-pending.deltaY * pending.sensitivity), MIN_Z, MAX_Z);
        const next = {
          z: nz,
          x: sx - ((sx - v.x) * nz) / v.z,
          y: sy - ((sy - v.y) * nz) / v.z,
        };
        viewRef.current = next;
        writeCameraTransform(next);
      }
      if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = window.setTimeout(() => {
        wheelCommitTimerRef.current = null;
        setView(viewRef.current);
        persistView();
      }, 140);
    };
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest?.('textarea')) return;
      e.preventDefault();
      // Trackpad pinch sets ctrlKey. Pixel-only discrete notches cover browsers
      // that report a traditional mouse wheel in pixels instead of lines.
      const pixelMouseNotch = e.deltaX === 0
        && Math.abs(e.deltaY) >= 100
        && (Math.abs(e.deltaY) % 100 === 0 || Math.abs(e.deltaY) % 120 === 0);
      const mode = e.ctrlKey || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL || pixelMouseNotch ? 'zoom' : 'pan';
      const sensitivity = e.ctrlKey ? 0.01 : 0.001;
      const deltaScale = e.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 40
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientHeight : 1;
      let pending = pendingWheelRef.current;
      if (pending && pending.mode !== mode) {
        flushWheel();
        pending = null;
      }
      if (!pending) {
        pending = {
          mode,
          deltaX: 0,
          deltaY: 0,
          clientX: e.clientX,
          clientY: e.clientY,
          sensitivity,
        };
        pendingWheelRef.current = pending;
      }
      pending.deltaX += e.deltaX * deltaScale;
      pending.deltaY += e.deltaY * deltaScale;
      pending.clientX = e.clientX;
      pending.clientY = e.clientY;
      if (wheelFrameRef.current === null) {
        wheelFrameRef.current = requestAnimationFrame(() => {
          wheelFrameRef.current = null;
          flushWheel();
        });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheelFrameRef.current !== null) cancelAnimationFrame(wheelFrameRef.current);
      if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current);
      wheelFrameRef.current = null;
      wheelCommitTimerRef.current = null;
      pendingWheelRef.current = null;
    };
  }, []);

  // ── global keyboard (undo/redo/delete/shortcuts) ────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const meta = e.ctrlKey || e.metaKey;
      if (!target) return;
      const tag = target.tagName;
      if (target.closest?.('.modal-overlay')) return;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (target.isContentEditable) return;
      if ((tag === 'BUTTON' || tag === 'A' || target.closest?.('[role="button"]')) && e.key !== ' ' && !meta) return;
      if (meta && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (meta && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        if ((e.key === 'y' || e.key === 'Y') || e.shiftKey) redo();
        else undo();
        return;
      }
      if (meta && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (dirtyRef.current) flushSave();
        return;
      }
      if (meta && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        const ids = (docRef.current?.nodes ?? [])
          .filter((n) => !(n.section && collapsedSections.has(n.section)))
          .map((n) => n.id);
        setSelNodes(ids);
        setSelEdge(null);
        return;
      }
      if (meta && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); duplicateSelected(); return; }
      if (meta && (e.key === 'x' || e.key === 'X')) { e.preventDefault(); copySelected(); removeSelected(); return; }
      if (meta && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); pasteFromClipboard(); return; }
      if (e.key === 'Escape') {
        setConnectFrom(null);
        setSelNodes([]);
        setSelEdge(null);
        setMenuOpen(false);
        if (editing) commitEdit();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && (selNodes.length || selEdge)) {
        e.preventDefault();
        removeSelected();
        return;
      }
      // Arrow-key nudge of the selection (fine 4px, Shift = coarse 20px).
      // A rapid burst collapses into one undo entry (800ms quiet window).
      if (e.key.startsWith('Arrow') && selNodes.length && !readOnly) {
        e.preventDefault();
        const step = e.shiftKey ? NUDGE_COARSE : NUDGE_FINE;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const now = Date.now();
        const withHistory = now - nudgeAtRef.current > 800;
        nudgeAtRef.current = now;
        mutate(
          (d) => ({
            ...d,
            nodes: d.nodes.map((n) => (selNodes.includes(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
          }),
          withHistory
        );
        return;
      }
      if (readOnly) return;
      if (e.key === ' ' && !meta && !e.altKey && !target.closest?.('.cn-empty')) {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }
      if (!meta && (e.key === 'n' || e.key === 'N')) addNode('note');
      else if (!meta && (e.key === 'c' || e.key === 'C')) addNode('card');
      else if (!meta && (e.key === 't' || e.key === 'T')) addNode('text');
      else if (e.key === 'l' || e.key === 'L') {
        if (selNode) beginConnect(selNode);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [readOnly, selNodes, selEdge, editing, connectFrom, collapsedSections]);

  // ── pointer interactions (delegated to the canvas root) ─────
  const onPointerDown = (e: any) => {
    const el = containerRef.current;
    if (!el) return;
    const target = e.target as HTMLElement;
    const nodeEl = (target as Element).closest?.('.cn-node');
    const edgeEl = (target as Element).closest?.('.cn-edge');

    // Interactive controls INSIDE a node must never start a node drag —
    // the press belongs to them. (Without this, mousedown on the checkbox /
    // color dot / port drags the whole node under the pointer.)
    if (nodeEl && target.closest?.('.cn-check, .cn-node-colors, .cn-resize-handle, .cn-port')) return;

    // Commit the open text editor on any pointer-down outside the node being
    // edited — clicking another node, the background or a section must close it.
    if (editing && nodeEl?.getAttribute('data-id') !== editing) {
      commitEdit();
    }

    // Cache the container rect ONCE per gesture. Re-reading it on every
    // pointermove forces layout per frame and can desync mid-gesture.
    const rect = el.getBoundingClientRect();
    const cachedRect = { left: rect.left, top: rect.top };

    if (e.button === 1) {
      // Middle button always pans, over anything.
      dragRef.current = {
        kind: 'pan',
        cX: e.clientX,
        cY: e.clientY,
        startX: viewRef.current.x,
        startY: viewRef.current.y,
        rect: cachedRect,
      };
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button === 2) return; // right button → context menu only

    // Space held → always pan, even if clicking over a node.
    if (e.button === 0 && spaceHeld) {
      dragRef.current = {
        kind: 'pan',
        cX: e.clientX,
        cY: e.clientY,
        startX: viewRef.current.x,
        startY: viewRef.current.y,
        rect: cachedRect,
      };
      el.setPointerCapture(e.pointerId);
      return;
    }

    if (edgeEl && !readOnly) {
      const id = (edgeEl as HTMLElement).dataset.id!;
      setSelEdge(id);
      setSelNodes([]);
      return;
    }

    if (nodeEl) {
      const id = (nodeEl as HTMLElement).dataset.id!;
      const node = docRef.current?.nodes.find((n) => n.id === id);
      if (!node) return;
      e.stopPropagation();

      if (connectFrom) {
        // Armed connect mode: DON'T complete the edge on pointerdown. Keep the
        // press live so dragging out of the node moves it normally; if this is
        // just a click (no drag beyond the threshold) endDrag completes the
        // edge — a press that "grabs nothing" used to be swallowed here.
        dragRef.current = {
          kind: 'node',
          ids: [id],
          elements: [nodeEl as HTMLElement],
          startPos: { [id]: { x: node.x, y: node.y } },
          cX: e.clientX,
          cY: e.clientY,
          startX: node.x,
          startY: node.y,
          moved: false,
          connectDown: true,
          rect: cachedRect,
        };
        el.setPointerCapture(e.pointerId);
        return;
      }
      if (readOnly) {
        setSelNodes([id]);
        setSelEdge(null);
        return;
      }

      // Shift+click toggles the node in/out of the multi-selection.
      if (e.shiftKey) {
        setSelNodes((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
        setSelEdge(null);
        return;
      }

      // Multi-selection drag: if the clicked node is already in the current
      // selection keep all of them selected so the drag moves the whole group.
      // Otherwise reset to just the clicked node (normal single-click).
      const isInSel = selNodes.includes(id);
      const dragIds = isInSel && selNodes.length > 1 ? selNodes : [id];

      if (!isInSel) setSelNodes([id]);
      setSelEdge(null);

      if (e.button === 0) {
        // Build startPos for every node that will be dragged.
        const startPos: Record<string, { x: number; y: number }> = {};
        const dragIdSet = new Set(dragIds);
        const nodesById = new Map((docRef.current?.nodes ?? []).map((item) => [item.id, item] as const));
        const elements: HTMLElement[] = [];
        for (const element of el.querySelectorAll<HTMLElement>('.cn-node')) {
          const elementId = element.dataset.id;
          if (elementId && dragIdSet.has(elementId)) elements.push(element);
        }
        for (const nid of dragIds) {
          const n = nodesById.get(nid);
          if (n) startPos[nid] = { x: n.x, y: n.y };
        }
        dragRef.current = {
          kind: 'node',
          ids: dragIds,
          elements,
          startPos,
          cX: e.clientX,
          cY: e.clientY,
          startX: node.x,
          startY: node.y,
          moved: false,
          rect: cachedRect,
        };
        el.setPointerCapture(e.pointerId);
      }
      return;
    }

    // Background
    if (connectFrom) {
      setConnectFrom(null);
      return;
    }
    if (e.button === 0) {
      // Left-drag on empty canvas → marquee selection (rubber band).
      const w = worldFromClient(e.clientX, e.clientY);
      dragRef.current = {
        kind: 'marquee',
        cX: e.clientX,
        cY: e.clientY,
        startX: w.x,
        startY: w.y,
        endX: w.x,
        endY: w.y,
        moved: false,
        pre: JSON.stringify(docRef.current),
        rect: cachedRect,
      };
      el.setPointerCapture(e.pointerId);
      setSelNodes([]);
      setSelEdge(null);
      setMenuOpen(false);
    }
  };

  // During a node drag/resize the nodes move transform-only (no doc render),
  // so connected edge paths would freeze and jump on drop. Re-derive the
  // touched edges' `d` (and label midpoint) imperatively from the drag start
  // positions + live delta — same formula as renderEdges, no React render.
  const syncEdgesDuringDrag = (wdx: number, wdy: number) => {
    const cur = docRef.current;
    const root = containerRef.current;
    if (!cur || !root || !cur.edges.length) return;
    const dr = dragRef.current;
    const posOf = (id: string) => {
      const node = cur.nodes.find((n) => n.id === id);
      if (!node) return null;
      const sp = dr?.startPos?.[id];
      return sp ? { x: sp.x + wdx, y: sp.y + wdy, w: node.w, h: node.h } : node;
    };
    for (const edge of cur.edges) {
      const a = posOf(edge.from);
      const b = posOf(edge.to);
      if (!a || !b) continue;
      if (!dr?.startPos?.[edge.from] && !dr?.startPos?.[edge.to] && dr?.kind !== 'resize') continue;
      const x1 = a.x + a.w / 2; const y1 = a.y + a.h / 2;
      const x2 = b.x + b.w / 2; const y2 = b.y + b.h / 2;
      const dxa = Math.abs(x2 - x1); const dya = Math.abs(y2 - y1);
      const cx = dxa >= dya ? (x1 + x2) / 2 : x1;
      const cy = dxa >= dya ? y1 : (y1 + y2) / 2;
      const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
      const escId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(edge.id) : edge.id.replace(/([\\"\[\]])/g, '\\$1');
      root.querySelector(`[data-edge-hit="${escId}"]`)?.setAttribute('d', d);
      root.querySelector(`[data-edge-line="${escId}"]`)?.setAttribute('d', d);
      const label = root.querySelector(`[data-edge-label="${escId}"]`);
      if (label) {
        label.setAttribute('x', String((x1 + 2 * cx + x2) / 4));
        label.setAttribute('y', String((y1 + 2 * cy + y2) / 4));
      }
    }
  };

  const processPointerMove = (clientX: number, clientY: number) => {
    const dr = dragRef.current;
    if (!readOnly) {
      const w = worldFromClient(clientX, clientY, dr?.rect);
      sendCursor(w.x, w.y);
    }
    if (connectFrom) {
      const w = worldFromClient(clientX, clientY);
      connectEndRef.current = w;
      const line = containerRef.current?.querySelector<SVGLineElement>('.cn-connect-line');
      if (line) {
        line.setAttribute('x2', String(w.x));
        line.setAttribute('y2', String(w.y));
      }
    }
    if (!dr) return;
    const dx = clientX - dr.cX;
    const dy = clientY - dr.cY;
    if (dr.kind === 'pan') {
      const next = { ...viewRef.current, x: dr.startX + dx, y: dr.startY + dy };
      viewRef.current = next;
      // Avoid a component render per frame; endDrag commits this camera state.
      writeCameraTransform(next);
    } else if (dr.kind === 'marquee') {
      const w = worldFromClient(clientX, clientY, dr.rect);
      if (!dr.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      dr.moved = true;
      dr.endX = w.x;
      dr.endY = w.y;
      const marq = containerRef.current?.querySelector('.cn-marquee');
      if (marq) {
        marq.setAttribute('display', 'inline');
        marq.setAttribute('x', String(Math.min(dr.startX, w.x)));
        marq.setAttribute('y', String(Math.min(dr.startY, w.y)));
        marq.setAttribute('width', String(Math.abs(w.x - dr.startX)));
        marq.setAttribute('height', String(Math.abs(w.y - dr.startY)));
      }
    } else if (dr.kind === 'resize' && dr.resize) {
      if (!dr.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      const z = viewRef.current.z;
      dr.moved = true;
      dr.resize.pre ||= JSON.stringify(docRef.current);
      const nw = clamp(dr.startX + dx / z, 60, 900);
      const nh = clamp(dr.startY + dy / z, 40, 900);
      const node = docRef.current?.nodes.find((n) => n.id === dr.resize!.id);
      if (!node) return;
      node.w = nw;
      node.h = nh;
      const el = containerRef.current?.querySelector<HTMLElement>(`.cn-node[data-id="${dr.resize.id}"]`);
      if (el) {
        el.style.width = `${nw}px`;
        el.style.height = `${nh}px`;
      }
      syncEdgesDuringDrag(0, 0);
    } else if (dr.ids && dr.ids.length) {
      if (!dr.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      const z = viewRef.current.z;
      const firstMove = !dr.moved;
      dr.moved = true;
      dr.pre ||= JSON.stringify(docRef.current);
      for (const element of dr.elements ?? []) {
        if (firstMove) element.style.willChange = 'transform';
        element.style.transform = `translate3d(${dx / z}px, ${dy / z}px, 0)`;
      }
      syncEdgesDuringDrag(dx / z, dy / z);
    }
  };

  // Coalesce pointer work to a visual frame; release flushes the final coordinates.
  const flushPointerMove = () => {
    const point = pendingPointerRef.current;
    if (!point) return;
    pendingPointerRef.current = null;
    if (pointerFrameRef.current !== null) {
      cancelAnimationFrame(pointerFrameRef.current);
      pointerFrameRef.current = null;
    }
    processPointerMove(point.clientX, point.clientY);
  };

  const onPointerMove = (e: any) => {
    pendingPointerRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (pointerFrameRef.current === null) {
      pointerFrameRef.current = requestAnimationFrame(() => {
        pointerFrameRef.current = null;
        flushPointerMove();
      });
    }
  };

  const endDrag = (e: any, cancelled = false) => {
    flushPointerMove();
    const dr = dragRef.current;
    dragRef.current = null;
    for (const element of dr?.elements ?? []) {
      element.style.transform = '';
      element.style.willChange = '';
    }
    // Release from the element the capture was SET on (the canvas root), not
    // from wherever the pointer ended up — and only if WE own this pointer id.
    try {
      const root = containerRef.current;
      if (root && root.hasPointerCapture?.(e.pointerId)) root.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (!dr) return;
    if (dr.kind === 'pan') {
      setViewState(viewRef.current);
      return;
    }
    // Armed connect mode: a SIMPLE click (no drag) completes the edge.
    if (!cancelled && dr.kind === 'node' && dr.connectDown && !dr.moved) {
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cn-node') as HTMLElement | null;
      const targetId = target?.dataset?.id;
      if (targetId && connectFrom && targetId !== connectFrom) addEdge(connectFrom, targetId);
      setConnectFrom(null);
      return;
    }
    // A connect-mode press that DRAGGED AWAY falls through to the normal
    // node-drag commit below (history + save) — connect mode stays armed so
    // the user can still click the target next.
    if (dr.kind === 'marquee') {
      const marq = containerRef.current?.querySelector('.cn-marquee');
      if (marq) marq.setAttribute('display', 'none');
      if (dr.moved) {
        const cur = docRef.current;
        const ex = dr.endX ?? dr.startX;
        const ey = dr.endY ?? dr.startY;
        const sx = Math.min(dr.startX, ex);
        const sy = Math.min(dr.startY, ey);
        const sw = Math.abs(ex - dr.startX);
        const sh = Math.abs(ey - dr.startY);
        const hit = (cur?.nodes ?? []).filter(
          (n) =>
            n.x < sx + sw && n.x + n.w > sx && n.y < sy + sh && n.y + n.h > sy
        );
        if (hit.length) setSelNodes(hit.map((n) => n.id));
      }
      return;
    }
    if (dr.kind === 'resize' && dr.resize && dr.moved) {
      const cur = docRef.current;
      if (cur && dr.resize.pre) {
        histRef.current = [...histRef.current.slice(-(HISTORY_DEPTH - 1)), dr.resize.pre];
        setCanUndo(true);
      }
      redoRef.current = [];
      setCanRedo(false);
      if (cur) {
        docRef.current = { ...cur, nodes: cur.nodes.map((n) => n) };
        setDoc(docRef.current);
        if (liveOpsRef.current) { queueOps(); flushOps(); setSaveState('saved'); }
        else scheduleSave();
      }
      return;
    }
    if (dr.kind !== 'node' || !dr.ids?.length || !dr.moved) return;
    const cur = docRef.current;
    if (!cur) return;
    // A real drag: commit exactly ONE undo entry from the pre-drag snapshot,
    // then one re-render with the final positions. Plain clicks (moved=false)
    // never touch history or write anything.
    if (dr.pre) {
      histRef.current = [...histRef.current.slice(-(HISTORY_DEPTH - 1)), dr.pre];
      setCanUndo(true);
    }
    redoRef.current = [];
    setCanRedo(false);
    const dx = (e.clientX - dr.cX) / viewRef.current.z;
    const dy = (e.clientY - dr.cY) / viewRef.current.z;
    const next = {
      ...cur,
      nodes: cur.nodes.map((n) =>
        dr!.startPos?.[n.id]
          ? {
              ...n,
              x: snapCoord(dr!.startPos![n.id].x + dx),
              y: snapCoord(dr!.startPos![n.id].y + dy),
            }
          : n
      ),
    };

    docRef.current = next;
    setDoc(next);
    if (liveOpsRef.current) { queueOps(); flushOps(); setSaveState('saved'); }
    else scheduleSave();
  };

  // ── editing (inline textarea) ─────────────────────────────────
  // The textarea is inserted on the same tick editing starts, and an autofocus
  // attribute is inert on a dynamically created element — so "double-click to
  // edit" used to leave the keyboard on the canvas, unable to type and unable
  // to ever see the editor's focus ring.
  useEffect(() => {
    if (editing) editorRef.current?.focus();
  }, [editing]);
  const startEdit = (id: string) => {
    if (readOnly) return;
    const node = docRef.current?.nodes.find((n) => n.id === id);
    if (!node || node.type === 'image') return;
    editPreRef.current = node ? { id, text: node.text ?? '' } : null;
    editHistPushedRef.current = false;
    if (justAddedRef.current !== id) justAddedRef.current = null;
    setEditing(id);
  };
  const neededHeight = (node: CanvasNode, text: string) => {
    const fontSize = node.type === 'text' ? (node.fontSize ?? 18) : (node.fontSize ?? 13);
    const narrow = node.type === 'shape' && node.shape === 'database';
    const innerW = Math.max(40, node.w - 22) * (narrow ? 0.6 : 1);
    const charsPerLine = Math.max(8, Math.floor(innerW / (fontSize * 0.6)));
    let lines = 0;
    for (const para of text.split('\n')) {
      let weighted = 0;
      for (const ch of para) {
        const cp = ch.codePointAt(0) ?? 0;
        const wide = (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xa960 && cp <= 0xa97f) || (cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x2fa1f) || cp > 0xffff;
        weighted += wide ? 2 : 1;
      }
      lines += Math.max(1, Math.ceil(weighted / charsPerLine));
    }
    return Math.min(900, Math.ceil(lines * fontSize * 1.4) + 24);
  };
  const commitEdit = () => {
    if (growRafRef.current !== null) {
      cancelAnimationFrame(growRafRef.current);
      growRafRef.current = null;
    }
    const pre = editPreRef.current;
    editPreRef.current = null;
    setEditing(null);
    if (!pre || !docRef.current) return;
    const node = docRef.current.nodes.find((n) => n.id === pre.id);
    if (!node) {
      if (justAddedRef.current === pre.id) justAddedRef.current = null;
      return;
    }
    const wasJustAdded = justAddedRef.current === node.id;
    justAddedRef.current = null;
    if (wasJustAdded && !(node.text ?? '').trim()) {
      removeNode(node.id);
      return;
    }
    const refocusId = node.id;
    if (refocusRafRef.current !== null) cancelAnimationFrame(refocusRafRef.current);
    refocusRafRef.current = requestAnimationFrame(() => {
      refocusRafRef.current = null;
      if (!syncAliveRef.current) return;
      if (readOnly) return;
      if (document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>(`[data-id="${refocusId}"]`)?.focus({ preventScroll: true });
    });
    if (node.type === 'frame' || node.type === 'image') return;
    const text = node.text ?? '';
    if (!text) return;
    const needed = neededHeight(node, text);
    if (needed > node.h) patchNode(node.id, { h: needed }, false);
  };
  const onEditorInput = (id: string, e: any) => {
    // One history snapshot per editing session (on the first keystroke),
    // never one per character.
    if (!editHistPushedRef.current) {
      pushHistory();
      editHistPushedRef.current = true;
    }
    patchNode(id, { text: e.currentTarget.value }, false);
    if (growRafRef.current === null) {
      growRafRef.current = requestAnimationFrame(() => {
        growRafRef.current = null;
        if (!syncAliveRef.current) return;
        const node = docRef.current?.nodes.find((n) => n.id === id);
        if (!node || node.type === 'frame' || node.type === 'image') return;
        const needed = neededHeight(node, node.text ?? '');
        if (needed > node.h) patchNode(id, { h: needed }, false);
      });
    }
  };
  const onEditorKey = (e: any) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      (e.currentTarget as HTMLTextAreaElement).blur();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLTextAreaElement).blur();
    }
  };
  const onNodeKeyDown = (e: any, node: CanvasNode) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' && connectFrom && connectFrom !== node.id && !readOnly) {
      e.preventDefault();
      e.stopPropagation();
      setSelNodes([node.id]);
      setSelEdge(null);
      addEdge(connectFrom, node.id);
      setConnectFrom(null);
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    setSelNodes([node.id]);
    setSelEdge(null);
    startEdit(node.id);
  };

  // ── push selected cards → project notes ─────────────────
  const pushSelectionToNotes = async () => {
    if (!selNodes.length || readOnly || pushingNotes) return;
    const d = docRef.current;
    if (!d) return;
    const picked = selNodes
      .map((id) => d.nodes.find((n) => n.id === id))
      .filter(Boolean) as CanvasNode[];
    if (!picked.length) return;
    const fresh: NoteItem[] = picked.map((n) => ({
      id: freshId('n').slice(0, 40),
      text: (n.text ?? '').trim(),
      kind: n.type === 'card' ? ('goal' as const) : ('idea' as const),
      done: n.type === 'card' && n.done === true,
      createdAt: new Date().toISOString(),
    })).filter((n) => n.text);
    if (!fresh.length) {
      setNotice(t('canvas.noticePushEmpty'));
      return;
    }
    setPushingNotes(true);
    try {
      const existing = await getProjectNotes(slugRef.current);
      const existingTexts = new Set((existing.items || []).map((n) => n.text.trim()));
      const freshOnly = fresh.filter((n) => !existingTexts.has(n.text));
      if (!freshOnly.length) {
        setNotice(t('canvas.noticePushDuplicates'));
        return;
      }
      // Client-side cap mirrors the backend MAX_ITEMS=300 so a near-full list
      // fails fast with clear feedback instead of a 400 from the server.
      const room = 300 - (existing.items?.length ?? 0);
      if (room <= 0) {
        setNotice(t('canvas.noticePushLimit', { max: 300 }));
        return;
      }
      const merged = [...freshOnly.slice(0, room), ...(existing.items || [])].slice(0, 300);
      await saveProjectNotes(slugRef.current, merged);
      setNotice(t('canvas.noticePushed', { n: Math.min(freshOnly.length, room) }));
    } catch (err: any) {
      setNotice(t('canvas.noticePushFailed', { error: err.message || '' }));
    } finally {
      setPushingNotes(false);
    }
  };

  // ── PNG export (2D re-render of the board) ───────────────
  const exportPng = async () => {
    const d = docRef.current;
    if (!d || !d.nodes.length) {
      setNotice(t('canvas.noticeExportEmpty'));
      return;
    }
    const PAD = 32;
    const minX = Math.min(...d.nodes.map((n) => n.x)) - PAD;
    const minY = Math.min(...d.nodes.map((n) => n.y)) - PAD;
    const maxX = Math.max(...d.nodes.map((n) => n.x + n.w)) + PAD;
    const maxY = Math.max(...d.nodes.map((n) => n.y + n.h)) + PAD;
    const width = Math.min(Math.max(maxX - minX, 1), 8000);
    const height = Math.min(Math.max(maxY - minY, 1), 8000);
    const scale = Math.min(2, Math.max(0.1, 8000 / Math.max(width, height)));

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(scale, scale);

    // Backdrop — same panel tone as the on-screen board.
    ctx.fillStyle = '#17181d';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#23252b';
    ctx.lineWidth = 1;
    for (let gx = -((minX % 24) + 24) % 24; gx < width; gx += 24) {
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, height); ctx.stroke();
    }
    for (let gy = -((minY % 24) + 24) % 24; gy < height; gy += 24) {
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(width, gy); ctx.stroke();
    }

    const byId = new Map(d.nodes.map((n) => [n.id, n]));
    const ox = -minX;
    const oy = -minY;

    const loadedImages = new Map<string, HTMLImageElement>();
    await Promise.all(d.nodes.filter((n) => n.type === 'image' && n.src).map(async (n) => {
      const img = new Image();
      await new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
        img.src = n.src as string;
      });
      if (img.naturalWidth > 0 && img.naturalHeight > 0) loadedImages.set(n.id, img);
    }));

    // Edges — the same quadratic curve as the on-screen renderer.
    for (const edge of d.edges) {
      const a = byId.get(edge.from);
      const b = byId.get(edge.to);
      if (!a || !b) continue;
      const x1 = a.x + a.w / 2 + ox;
      const y1 = a.y + a.h / 2 + oy;
      const x2 = b.x + b.w / 2 + ox;
      const y2 = b.y + b.h / 2 + oy;
      const dxa = Math.abs(x2 - x1);
      const dya = Math.abs(y2 - y1);
      const cx = dxa >= dya ? (x1 + x2) / 2 : x1;
      const cy = dxa >= dya ? y1 : (y1 + y2) / 2;
      ctx.strokeStyle = '#7d8289';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(cx, cy, x2, y2);
      ctx.stroke();
      // Arrowhead oriented along the arrival tangent.
      const ang = Math.atan2(y2 - cy, x2 - cx);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 8 * Math.cos(ang - 0.4), y2 - 8 * Math.sin(ang - 0.4));
      ctx.lineTo(x2 - 8 * Math.cos(ang + 0.4), y2 - 8 * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fillStyle = '#7d8289';
      ctx.fill();
    }

    // Nodes — rounded rect, color swatch, wrapped text, ✓ for done cards.
    const R = 10;
    for (const n of d.nodes) {
      const x = n.x + ox;
      const y = n.y + oy;
      ctx.beginPath();
      if (n.type === 'shape') {
        const cx = x + n.w / 2;
        const cy = y + n.h / 2;
        switch (n.shape) {
          case 'database': {
            const ry = Math.min(12, n.h * 0.12);
            ctx.moveTo(x, y + ry);
            ctx.ellipse(cx, y + ry, n.w / 2, ry, 0, Math.PI, Math.PI * 2);
            ctx.lineTo(x + n.w, y + n.h - ry);
            ctx.ellipse(cx, y + n.h - ry, n.w / 2, ry, 0, 0, Math.PI);
            break;
          }
          case 'cloud': {
            const u = Math.min(n.w, n.h);
            ctx.rect(x, y + n.h * 0.35, n.w, n.h * 0.65);
            ctx.moveTo(x + n.w * 0.32 + u * 0.34, y + n.h * 0.45);
            ctx.arc(x + n.w * 0.32, y + n.h * 0.45, u * 0.34, 0, Math.PI * 2);
            ctx.moveTo(x + n.w * 0.55 + u * 0.42, y + n.h * 0.28);
            ctx.arc(x + n.w * 0.55, y + n.h * 0.28, u * 0.42, 0, Math.PI * 2);
            ctx.moveTo(x + n.w * 0.78 + u * 0.28, y + n.h * 0.5);
            ctx.arc(x + n.w * 0.78, y + n.h * 0.5, u * 0.28, 0, Math.PI * 2);
            break;
          }
          case 'api':
            ctx.moveTo(x + n.w * 0.25, y);
            ctx.lineTo(x + n.w * 0.75, y);
            ctx.lineTo(x + n.w, cy);
            ctx.lineTo(x + n.w * 0.75, y + n.h);
            ctx.lineTo(x + n.w * 0.25, y + n.h);
            ctx.lineTo(x, cy);
            break;
          case 'queue':
            ctx.moveTo(x + n.w * 0.18, y);
            ctx.lineTo(x + n.w, y);
            ctx.lineTo(x + n.w * 0.82, y + n.h);
            ctx.lineTo(x, y + n.h);
            break;
          case 'document': {
            const by = y + n.h * 0.88;
            ctx.moveTo(x, y);
            ctx.lineTo(x + n.w, y);
            ctx.lineTo(x + n.w, by);
            ctx.quadraticCurveTo(x + n.w * 0.75, y + n.h, x + n.w * 0.5, by);
            ctx.quadraticCurveTo(x + n.w * 0.25, y + n.h * 0.76, x, by);
            break;
          }
          case 'actor': {
            const u = Math.min(n.w, n.h);
            ctx.moveTo(cx + u * 0.16, y + n.h * 0.3);
            ctx.arc(cx, y + n.h * 0.3, u * 0.16, 0, Math.PI * 2);
            ctx.moveTo(cx - n.w * 0.32, y + n.h * 0.78);
            ctx.ellipse(cx, y + n.h * 0.78, n.w * 0.32, u * 0.24, 0, Math.PI, 0, true);
            break;
          }
          default:
            ctx.moveTo(x + R, y);
            ctx.arcTo(x + n.w, y, x + n.w, y + n.h, R);
            ctx.arcTo(x + n.w, y + n.h, x, y + n.h, R);
            ctx.arcTo(x, y + n.h, x, y, R);
            ctx.arcTo(x, y, x + n.w, y, R);
            break;
        }
        ctx.closePath();
      } else {
        ctx.moveTo(x + R, y);
        ctx.arcTo(x + n.w, y, x + n.w, y + n.h, R);
        ctx.arcTo(x + n.w, y + n.h, x, y + n.h, R);
        ctx.arcTo(x, y + n.h, x, y, R);
        ctx.arcTo(x, y, x + n.w, y, R);
        ctx.closePath();
      }
      ctx.fillStyle = EXPORT_COLORS[n.color ?? 'yellow'] ?? EXPORT_COLORS.yellow;
      ctx.fill();
      if (n.type === 'shape' && n.shape === 'server') {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.lineWidth = 1.5;
        for (const fy of [1 / 3, 2 / 3]) {
          ctx.beginPath();
          ctx.moveTo(x, y + n.h * fy);
          ctx.lineTo(x + n.w, y + n.h * fy);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(74, 222, 128, 0.9)';
        for (const fy of [1 / 6, 1 / 2, 5 / 6]) {
          ctx.beginPath();
          ctx.arc(x + 10, y + n.h * fy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
        for (const fy of [1 / 6, 1 / 2, 5 / 6]) {
          ctx.fillRect(x + n.w - 24, y + n.h * fy - 2, 12, 4);
        }
      }
      if (n.type === 'shape' && (n.shape === 'cloud' || n.shape === 'api' || n.shape === 'queue' || n.shape === 'document')) {
        const icx = x + n.w / 2;
        const icy = y + n.h / 2;
        ctx.save();
        ctx.clip();
        if (n.shape === 'cloud') {
          const s = Math.min(n.w, n.h) * 0.52;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
          ctx.lineWidth = Math.max(1.5, s * 0.045);
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(icx - s * 0.5, icy + s * 0.22);
          ctx.quadraticCurveTo(icx - s * 0.56, icy - s * 0.05, icx - s * 0.3, icy - s * 0.09);
          ctx.quadraticCurveTo(icx - s * 0.1, icy - s * 0.36, icx + s * 0.12, icy - s * 0.28);
          ctx.quadraticCurveTo(icx + s * 0.38, icy - s * 0.26, icx + s * 0.44, icy + s * 0.02);
          ctx.quadraticCurveTo(icx + s * 0.58, icy + s * 0.1, icx + s * 0.48, icy + s * 0.22);
          ctx.closePath();
          ctx.stroke();
        } else if (n.shape === 'api') {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
          ctx.font = `bold ${Math.max(10, Math.round(n.h * 0.28))}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('</>', icx, icy);
        } else if (n.shape === 'queue') {
          const barW = n.w * 0.36;
          const barH = Math.max(3, n.h * 0.06);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
          for (const off of [-0.16, 0, 0.16]) {
            ctx.fillRect(icx - barW / 2, icy + n.h * off - barH / 2, barW, barH);
          }
        } else {
          const dw = n.w * 0.4;
          const dh = n.h * 0.64;
          const dx = icx - dw / 2;
          const dy = icy - dh / 2;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(dx, dy);
          ctx.lineTo(dx + dw * 0.72, dy);
          ctx.lineTo(dx + dw, dy + dh * 0.22);
          ctx.lineTo(dx + dw, dy + dh);
          ctx.lineTo(dx, dy + dh);
          ctx.closePath();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(dx + dw * 0.72, dy);
          ctx.lineTo(dx + dw * 0.72, dy + dh * 0.22);
          ctx.lineTo(dx + dw, dy + dh * 0.22);
          ctx.stroke();
          for (const fy of [0.45, 0.62]) {
            ctx.beginPath();
            ctx.moveTo(dx + dw * 0.18, dy + dh * fy);
            ctx.lineTo(dx + dw * 0.82, dy + dh * fy);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
      if (n.type === 'image') {
        const img = loadedImages.get(n.id);
        if (img) {
          ctx.save();
          ctx.clip();
          const coverScale = Math.max(n.w / img.naturalWidth, n.h / img.naturalHeight);
          const dw = img.naturalWidth * coverScale;
          const dh = img.naturalHeight * coverScale;
          ctx.drawImage(img, x + (n.w - dw) / 2, y + (n.h - dh) / 2, dw, dh);
          ctx.restore();
        }
        continue;
      }

      ctx.fillStyle = '#e8e9ea';
      const fontSize = n.fontSize ?? 13;
      const FONT = `${fontSize}px "Inter", system-ui, sans-serif`;
      ctx.font = FONT;
      const isDoneCard = n.type === 'card' && n.done;
      const textLeft = x + 10 + (isDoneCard ? 18 : 0);
      const textRight = x + n.w - 10;
      const maxPx = textRight - textLeft;
      const lines = wrapExportTextPx(n.text || '', maxPx, FONT);
      const lineH = fontSize * 1.4;
      const startY = y + Math.max(fontSize + 2, 14);
      const textAlign = (n.type === 'shape' ? n.align ?? n.textAlign : n.textAlign) ?? (document.documentElement.dir === 'rtl' ? 'right' : 'left');
      ctx.textAlign = textAlign;
      const textX = textAlign === 'center' ? (textLeft + textRight) / 2 : textAlign === 'right' ? textRight : textLeft;
      lines.forEach((line, li) => {
        const ty = startY + li * lineH;
        if (ty > y + n.h - 4) return;
        if (isDoneCard && li === 0) {
          ctx.fillStyle = '#3fb950';
          ctx.textAlign = 'left';
          ctx.fillText('✓', x + 10, ty);
          ctx.fillStyle = '#e8e9ea';
          ctx.textAlign = textAlign;
        }
        ctx.fillText(line, textX, ty);
      });
      if (!lines.length) {
        ctx.fillStyle = 'rgba(232, 233, 234, 0.4)';
        ctx.fillText('…', textX, startY);
      }
    }

    canvas.toBlob((blob) => {
      if (!blob) { setNotice(t('canvas.noticeExportFailed')); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `canvas-${slug}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    }, 'image/png');
  };

  // Double-click on empty canvas creates a note right under the cursor.
  const onRootDblClick = (e: any) => {
    if (readOnly) return;
    const eventTarget = e.target as Element;
    const target = document.elementFromPoint(e.clientX, e.clientY) ?? eventTarget;
    const node = target.closest?.('.cn-node') as HTMLElement | null;
    if (node) {
      const id = node.dataset.id;
      if (id) {
        const found = docRef.current?.nodes.find((n) => n.id === id);
        if (found?.type === 'image') {
          setSelNodes([id]);
          setSelEdge(null);
          focusAltInput();
        } else {
          startEdit(id);
        }
      }
      return;
    }
    if (target.closest?.('.cn-edge') || eventTarget.closest?.('.cn-edge')) return;
    if (Date.now() - placeholderClickAtRef.current < 500) return;
    addNode('note', worldFromClient(e.clientX, e.clientY));
  };

  const toggleDone = (id: string, done: boolean) => patchNode(id, { done });

  if (loadError) {
    return (
      <div class="panel" style="margin-top: 8px">
        <div class="empty-state">
          <div style="color: var(--danger); margin-bottom: 8px">{t('canvas.loadError')}</div>
          <div class="dim">{loadError}</div>
          <button class="btn-ghost sm" style="margin-top: 12px" onClick={() => window.location.reload()}>
            {t('canvas.reload')}
          </button>
        </div>
      </div>
    );
  }

  const selected = selNode ? (doc?.nodes.find((n) => n.id === selNode) ?? null) : null;
  const selectedNodeIds = new Set(selNodes);
  const selectedNodes = doc?.nodes.filter((node) => selectedNodeIds.has(node.id)) ?? [];
  const selectedFontSize = selectedNodes.length && selectedNodes.every((node) => node.type === 'note' || node.type === 'card' || node.type === 'text' || node.type === 'shape' || node.type === 'frame') && selectedNodes.every((node) => (node.fontSize ?? 13) === (selectedNodes[0].fontSize ?? 13))
    ? selectedNodes[0].fontSize ?? 13
    : null;
  const effectiveAlign = (node: CanvasNode) => (node.type === 'shape' ? node.align ?? node.textAlign : node.textAlign) ?? (document.documentElement.dir === 'rtl' ? 'right' : 'left');
  const selectedTextAlign = selectedNodes.length && selectedNodes.every((node) => effectiveAlign(node) === effectiveAlign(selectedNodes[0]))
    ? effectiveAlign(selectedNodes[0])
    : null;
  const ctxMenuNode = ctxMenu?.nodeId ? doc?.nodes.find((n) => n.id === ctxMenu.nodeId) ?? null : null;
  const selectedEdgeObj = selEdge ? doc?.edges.find((e) => e.id === selEdge) ?? null : null;
  const editingEdge = editingEdgeId ? doc?.edges.find((e) => e.id === editingEdgeId) ?? null : null;
  const editingEdgeScreen = (() => {
    if (!editingEdge || !doc) return null;
    const a = doc.nodes.find((n) => n.id === editingEdge.from);
    const b = doc.nodes.find((n) => n.id === editingEdge.to);
    if (!a || !b) return null;
    const x1 = a.x + a.w / 2; const y1 = a.y + a.h / 2;
    const x2 = b.x + b.w / 2; const y2 = b.y + b.h / 2;
    const dxa = Math.abs(x2 - x1); const dya = Math.abs(y2 - y1);
    const cx = dxa >= dya ? (x1 + x2) / 2 : x1;
    const cy = dxa >= dya ? y1 : (y1 + y2) / 2;
    const wx = (x1 + 2 * cx + x2) / 4;
    const wy = (y1 + 2 * cy + y2) / 4;
    const sx = wx * view.z + view.x;
    const sy = wy * view.z + view.y;
    return {
      left: clamp(sx, 96, Math.max(96, canvasSize.width - 96)),
      top: clamp(sy, 22, Math.max(22, canvasSize.height - 22)),
    };
  })();

  const renderEdges = () => {
    if (!doc) return null;
    const nodesById = new Map(doc.nodes.map((node) => [node.id, node] as const));
    // Hide edges touching a collapsed section.
    const hidden = new Set(
      doc.nodes.filter((n) => n.section && collapsedSections.has(n.section)).map((n) => n.id)
    );
    const visible = doc.edges.filter((e) => !hidden.has(e.from) && !hidden.has(e.to));
    const src = connectFrom ? nodesById.get(connectFrom) ?? null : null;
    if (!visible.length && !src) return null;
    // Pre-compute a world→SVG path for every edge between live nodes.
    const edgePath = (edge: CanvasEdge): string | null => {
      const a = nodesById.get(edge.from);
      const b = nodesById.get(edge.to);
      if (!a || !b) return null;
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h / 2;
      const x2 = b.x + b.w / 2;
      const y2 = b.y + b.h / 2;
      // Control point biased by the dominant axis so curves read naturally.
      const dx = Math.abs(x2 - x1);
      const dy = Math.abs(y2 - y1);
      const cx = dx >= dy ? (x1 + x2) / 2 : x1;
      const cy = dx >= dy ? y1 : (y1 + y2) / 2;
      return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
    };
    return (
      <svg class="cn-svg" aria-hidden="true">
        <defs>
          <marker id={`arrow-${slug}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto-start-reverse">
            <path d="M 0.5 0.5 L 8.5 5 L 0.5 9.5 z" fill="var(--text-3)" />
          </marker>
        </defs>
        {visible.map((edge) => {
          const d = edgePath(edge);
          if (!d) return null;
          const selectedLine = selEdge === edge.id;
          const a = nodesById.get(edge.from)!;
          const b = nodesById.get(edge.to)!;
          const x1 = a.x + a.w / 2;
          const y1 = a.y + a.h / 2;
          const x2 = b.x + b.w / 2;
          const y2 = b.y + b.h / 2;
          const dx = Math.abs(x2 - x1);
          const dy = Math.abs(y2 - y1);
          const cx = dx >= dy ? (x1 + x2) / 2 : x1;
          const cy = dx >= dy ? y1 : (y1 + y2) / 2;
          return (
            <g key={edge.id}>
              <path
                class="cn-edge cn-edge-hit"
                data-id={edge.id}
                data-edge-hit={edge.id}
                d={d}
                stroke="transparent"
                stroke-width="16"
                fill="none"
                style="pointer-events: stroke; cursor: pointer"
                onPointerDown={(e: any) => {
                  e.stopPropagation();
                  if (readOnly) return;
                  setSelEdge(edge.id);
                  setSelNodes([]);
                }}
                onDblClick={(e: any) => {
                  e.stopPropagation();
                  openEdgeLabelEdit(edge.id);
                }}
              />
              <path
                class="cn-edge-line"
                data-edge-line={edge.id}
                d={d}
                stroke={selectedLine ? 'var(--accent)' : 'var(--text-3)'}
                stroke-width={selectedLine ? 2.5 : 1.5}
                fill="none"
                marker-end={`url(#arrow-${slug})`}
                style="pointer-events: none; transition: none"
              />
              {edge.label && (
                <text
                  class="cn-edge-label"
                  data-edge-label={edge.id}
                  x={(x1 + 2 * cx + x2) / 4}
                  y={(y1 + 2 * cy + y2) / 4}
                  text-anchor="middle"
                  dominant-baseline="central"
                  style={`font-size: ${edge.labelSize ?? 12}px`}
                >
                  {edge.label}
                </text>
              )}
            </g>
          );
        })}
        {src && (
          <line
            class="cn-connect-line"
            x1={src.x + src.w / 2}
            y1={src.y + src.h / 2}
            x2={connectEndRef.current?.x ?? src.x + src.w / 2}
            y2={connectEndRef.current?.y ?? src.y + src.h / 2}
          />
        )}
        <rect class="cn-marquee" x="0" y="0" width="0" height="0" display="none" />
      </svg>
    );
  };

  const sectionCounts = new Map<string, number>();
  const sectionIds = new Set((doc?.sections ?? []).map((section) => section.id));
  let unassignedCount = 0;
  for (const node of doc?.nodes ?? []) {
    if (node.section && sectionIds.has(node.section)) {
      sectionCounts.set(node.section, (sectionCounts.get(node.section) ?? 0) + 1);
    } else {
      unassignedCount++;
    }
  }
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const searchResults = normalizedSearch
    ? (doc?.nodes ?? []).filter((node) => (node.text ?? '').toLocaleLowerCase().includes(normalizedSearch))
    : [];
  const activeSearchIndex = searchResults.length && searchIndex >= 0 ? searchIndex % searchResults.length : -1;
  const activeSearchId = activeSearchIndex >= 0 ? searchResults[activeSearchIndex]?.id ?? null : null;
  const searchMatchIds = new Set(searchResults.map((node) => node.id));
  const minimapNodes = doc?.nodes ?? [];
  const minimapExtent = minimapNodes.reduce(
    (bounds, node) => ({
      left: Math.min(bounds.left, node.x),
      top: Math.min(bounds.top, node.y),
      right: Math.max(bounds.right, node.x + node.w),
      bottom: Math.max(bounds.bottom, node.y + node.h),
    }),
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  );
  const minimapBounds = minimapNodes.length
    ? {
      x: minimapExtent.left - MINIMAP_PADDING,
      y: minimapExtent.top - MINIMAP_PADDING,
      width: minimapExtent.right - minimapExtent.left + MINIMAP_PADDING * 2,
      height: minimapExtent.bottom - minimapExtent.top + MINIMAP_PADDING * 2,
    }
    : null;
  const minimapScale = minimapBounds
    ? Math.min((MINIMAP_WIDTH - MINIMAP_PADDING * 2) / minimapBounds.width, (MINIMAP_HEIGHT - MINIMAP_PADDING * 2) / minimapBounds.height)
    : 1;
  const minimapOffset = minimapBounds
    ? {
      x: (MINIMAP_WIDTH - minimapBounds.width * minimapScale) / 2 - minimapBounds.x * minimapScale,
      y: (MINIMAP_HEIGHT - minimapBounds.height * minimapScale) / 2 - minimapBounds.y * minimapScale,
    }
    : { x: 0, y: 0 };
  const minimapNodeById = minimapOpen
    ? new Map(minimapNodes.map((node) => [node.id, node] as const))
    : null;
  const navigateMinimap = (event: MouseEvent) => {
    if (!minimapBounds || !minimapScale || !canvasSize.width || !canvasSize.height) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const worldX = ((event.clientX - rect.left) / rect.width * MINIMAP_WIDTH - minimapOffset.x) / minimapScale;
    const worldY = ((event.clientY - rect.top) / rect.height * MINIMAP_HEIGHT - minimapOffset.y) / minimapScale;
    const current = viewRef.current;
    setViewState({
      ...current,
      x: canvasSize.width / 2 - worldX * current.z,
      y: canvasSize.height / 2 - worldY * current.z,
    });
  };
  const navigateSearch = (direction: number) => {
    if (!searchResults.length) return;
    const nextIndex = activeSearchIndex < 0
      ? direction > 0 ? 0 : searchResults.length - 1
      : (activeSearchIndex + direction + searchResults.length) % searchResults.length;
    const node = searchResults[nextIndex];
    if (node.section) {
      setCollapsedSections((previous) => {
        if (!previous.has(node.section!)) return previous;
        const next = new Set(previous);
        next.delete(node.section!);
        return next;
      });
    }
    setSearchIndex(nextIndex);
    setSelNodes([node.id]);
    setSelEdge(null);
    fitView([node.id]);
  };

  return (
    <div class={`canvas-wrap ${isFullscreen ? 'cn-fullscreen' : ''}`} ref={wrapRef}>
      <h2 class="panel-title" style="display:flex;align-items:center;gap:6px">
        {t('canvas.title')}
        {!readOnly && <span class="dim" style="font-weight:400;font-size:0.7rem">{t('canvas.titleHint')}</span>}
      </h2>
      {/* Top toolbar: view controls + mode + save status */}
      <div class="cn-toolbar">
        <div class="cn-tb-group">
          <button class="cn-tb-btn" title={t('canvas.zoomOut')} aria-label={t('canvas.zoomOut')} onClick={() => zoomBy(1 / 1.2)}>
            <ZoomOut width={15} height={15} />
          </button>
          <button class="cn-tb-btn" title={t('canvas.zoomIn')} aria-label={t('canvas.zoomIn')} onClick={() => zoomBy(1.2)}>
            <ZoomIn width={15} height={15} />
          </button>
          <button class="cn-tb-btn" title={t('canvas.fitAll')} aria-label={t('canvas.fitAll')} onClick={() => fitView()}>
            <Maximize width={14} height={14} />
          </button>
          {selNodes.length > 0 && (
            <button class="cn-tb-btn" title={t('canvas.fitSelection')} aria-label={t('canvas.fitSelection')} onClick={() => fitView(selNodes)}>
              <Maximize width={14} height={14} />
            </button>
          )}
          <button class="cn-tb-btn cn-zoom-btn" title={t('canvas.resetZoom', { pct: Math.round(view.z * 100) })} aria-label={t('canvas.resetZoom', { pct: Math.round(view.z * 100) })} onClick={resetZoom}>
            {Math.round(view.z * 100)}%
          </button>
          <button class="cn-tb-btn" title={t('canvas.resetView')} aria-label={t('canvas.resetView')} onClick={resetView}>
            <Home width={14} height={14} />
          </button>
          <button class="cn-tb-btn" title={isFullscreen ? t('canvas.exitFullscreen') : t('canvas.fullscreen')} aria-label={isFullscreen ? t('canvas.exitFullscreen') : t('canvas.fullscreen')} onClick={toggleFullscreen}>
            {isFullscreen ? <Minimize2 width={15} height={15} /> : <Maximize2 width={15} height={15} />}
          </button>
          {minimapNodes.length >= 3 && (
            <button class={`cn-tb-btn ${minimapOpen ? 'cn-active' : ''}`} title={t('canvas.minimap')} aria-label={t('canvas.minimap')} aria-pressed={minimapOpen} onClick={() => setMinimapOpen((open) => !open)}>
              <MapIcon width={15} height={15} />
            </button>
          )}
          <button class="cn-tb-btn" title={t('canvas.exportPng')} aria-label={t('canvas.exportPng')} onClick={exportPng}>
            <ImageDown width={15} height={15} />
          </button>
          {peers.length > 0 && (
            <span class="cn-presence" title={peers.map((p) => p.displayName || p.username).join(', ')}>
              {peers.slice(0, 5).map((p, i) => {
                const label = p.displayName || p.username;
                const url = avatarUrl(p.id, (p.avatarExt as any) ?? null);
                return url ? (
                  <img key={p.id} class="cn-presence-avatar" src={url} style={{ '--pi': i } as any} alt={label} width={18} height={18} />
                ) : (
                  <span key={p.id} class="cn-presence-avatar cn-presence-initial" style={{ '--pi': i, '--pc': peerColor(p.id) } as any} aria-label={label}>
                    {(label || '?').slice(0, 1).toUpperCase()}
                  </span>
                );
              })}
              {peers.length > 5 && <span class="cn-presence-more">+{peers.length - 5}</span>}
              <span class="cn-presence-dot" aria-hidden="true" />
            </span>
          )}
        </div>
        <div class="cn-tb-group">
          <button class="cn-tb-btn" title={t('canvas.undo')} aria-label={t('canvas.undo')} disabled={!canUndo} onClick={undo}>
            <Undo2 width={14} height={14} />
          </button>
          <button class="cn-tb-btn" title={t('canvas.redo')} aria-label={t('canvas.redo')} disabled={!canRedo} onClick={redo}>
            <Redo2 width={14} height={14} />
          </button>
        </div>
        <div class="cn-tb-group">
          {!readOnly && (
            <button class="cn-tb-btn" title={t('canvas.addSection')} aria-label={t('canvas.addSection')} onClick={() => setAddSectionOpen(true)}>
              <Rows3 width={15} height={15} />
            </button>
          )}
          <button class={`cn-tb-btn ${connectFrom ? 'cn-active' : ''}`} title={t('canvas.connect')} aria-label={t('canvas.connect')} aria-pressed={!!connectFrom} disabled={readOnly || !selNode} onClick={() => (connectFrom ? setConnectFrom(null) : selNode && beginConnect(selNode))}>
            <Link2 width={15} height={15} />
            {connectFrom ? <span class="cn-tb-hint">{t('canvas.connectPickTarget')}</span> : null}
          </button>
          <span class="cn-stats-chip" title={t('canvas.stats', { nodes: doc?.nodes.length ?? 0, edges: doc?.edges.length ?? 0 })}>
            {t('canvas.stats', { nodes: doc?.nodes.length ?? 0, edges: doc?.edges.length ?? 0 })}
          </span>
          {readOnly && (
            <span class="cn-ro-chip" title={t('canvas.readOnlyChipTitle')} role="status">
              <Lock width={11} height={11} /> {t('canvas.readOnlyChip')}
            </span>
          )}
        </div>
        <details class="cn-shortcuts">
          <summary role="button" class="cn-tb-btn" title={t('canvas.shortcuts')} aria-label={t('canvas.shortcuts')}>
            <Keyboard width={15} height={15} />
          </summary>
          <div class="cn-shortcuts-popover" role="group" aria-label={t('canvas.shortcuts')}>
            <strong>{t('canvas.shortcuts')}</strong>
            <dl>
              <div><dt><kbd dir="ltr">Ctrl / ⌘ + F</kbd></dt><dd>{t('canvas.shortcutSearch')}</dd></div>
              {!readOnly && (
                <>
                  <div><dt><kbd dir="ltr">Ctrl / ⌘ + Z</kbd></dt><dd>{t('canvas.shortcutUndo')}</dd></div>
                  <div><dt><kbd dir="ltr">Ctrl / ⌘ + Shift + Z</kbd></dt><dd>{t('canvas.shortcutRedo')}</dd></div>
                  <div><dt><kbd dir="ltr">Ctrl / ⌘ + S</kbd></dt><dd>{t('canvas.shortcutSave')}</dd></div>
                  <div><dt><kbd dir="ltr">Ctrl / ⌘ + A</kbd></dt><dd>{t('canvas.shortcutSelectAll')}</dd></div>
                  <div><dt><kbd dir="ltr">N</kbd></dt><dd>{t('canvas.shortcutNewNote')}</dd></div>
                  <div><dt><kbd dir="ltr">C</kbd></dt><dd>{t('canvas.shortcutNewCard')}</dd></div>
                  <div><dt><kbd dir="ltr">T</kbd></dt><dd>{t('canvas.addText')}</dd></div>
                  <div><dt><kbd dir="ltr">L</kbd></dt><dd>{t('canvas.shortcutConnect')}</dd></div>
                  <div><dt><kbd dir="ltr">← ↑ → ↓</kbd></dt><dd>{t('canvas.shortcutMove')}</dd></div>
                  <div><dt><kbd dir="ltr">Shift + Arrow</kbd></dt><dd>{t('canvas.shortcutMoveFast')}</dd></div>
                </>
              )}
            </dl>
          </div>
        </details>
        <div class="cn-tb-spacer" />
        <div class="cn-save-state" role="status">
          {remoteUpdated && (
            <span class="cn-remote-banner">
              <Globe width={12} height={12} />
              {t('canvas.remoteUpdated')}
              <button class="cn-remote-load" onClick={() => {
                setRemoteUpdated(false);
                getProjectCanvas(slugRef.current)
                  .then((d) => {
                    docRef.current = d; setDoc(d);
                    baseDocRef.current = JSON.stringify(d);
                  })
                  .catch(() => { /* next nudge retries */ });
              }}>
                {t('canvas.remoteLoad')}
              </button>
              <button class="cn-remote-dismiss" aria-label={t('canvas.remoteDismiss')} onClick={() => setRemoteUpdated(false)}>
                <X width={11} height={11} />
              </button>
            </span>
          )}
          {saveState === 'saving' && <span class="dim">{t('canvas.saving')}</span>}
          {saveState === 'dirty' && <span class="dim">{t('canvas.unsaved')}</span>}
          {saveState === 'saved' && savedAt && !saveError && <span class="dim">{t('canvas.savedAt', { time: savedAt })}</span>}
          {saveError ? (
            <>
              <span class="cn-save-err">{t('canvas.saveFailed', { error: saveError })}</span>
              <button class="cn-tb-btn" onClick={() => { if (opsQueueRef.current.length) flushOps(); else flushSave(); }}>{t('canvas.saveRetry')}</button>
            </>
          ) : null}
        </div>
      </div>

      {doc && (
        <div class="cn-sections-bar" role="group" aria-label={t('canvas.sections')}>
          <div class="cn-sections-heading">
            <span class="cn-sections-title"><Rows3 width={14} height={14} />{t('canvas.sections')}</span>
            <span class="cn-sections-total">{t('canvas.sectionsCount', { count: doc.sections?.length ?? 0 })}</span>
          </div>
          <div class="cn-sections-list">
            {doc.sections?.map((s) => {
              const collapsed = collapsedSections.has(s.id);
              const count = sectionCounts.get(s.id) ?? 0;
              return (
                <span key={s.id} class={`cn-section-chip c-${s.color}`} title={t('canvas.sectionSummary', { name: s.name, count })}>
                  <button class="cn-section-toggle" aria-label={collapsed ? t('canvas.sectionExpand') : t('canvas.sectionCollapse')} onClick={() => toggleSection(s.id)}>
                    {collapsed ? <ChevronRight width={12} height={12} /> : <ChevronDown width={12} height={12} />}
                  </button>
                  <span class="cn-section-name">{s.name}</span>
                  <span class="cn-section-count">{count}</span>
                  {!readOnly && (
                    <button class="cn-section-del" aria-label={t('canvas.sectionDelete', { name: s.name })} onClick={() => setConfirmDelSection(s.id)}>
                      <X width={12} height={12} />
                    </button>
                  )}
                </span>
              );
            })}
            {unassignedCount > 0 && (
              <span class="cn-unassigned-chip">{t('canvas.unassignedCount', { count: unassignedCount })}</span>
            )}
            {!doc.sections?.length && !addSectionOpen && (
              readOnly
                ? <span class="cn-sections-empty">{t('canvas.sectionsEmpty')}</span>
                : (
                  <button class="cn-section-empty-action" onClick={() => setAddSectionOpen(true)}>
                    <Plus width={14} height={14} />{t('canvas.sectionAddFirst')}
                  </button>
                )
            )}
            {addSectionOpen && (
              <span class="cn-section-add">
                <input
                  autoFocus
                  class="cn-section-input"
                  placeholder={t('canvas.sectionNamePlaceholder')}
                  aria-label={t('canvas.sectionNameAria')}
                  onKeyDown={(e: any) => {
                    if (e.key === 'Enter') addSection(e.currentTarget.value);
                    if (e.key === 'Escape') setAddSectionOpen(false);
                  }}
                  onBlur={(e: any) => {
                    if (!e.currentTarget.parentElement?.contains(e.relatedTarget)) setAddSectionOpen(false);
                  }}
                />
                <button class="cn-section-ok" aria-label={t('canvas.sectionCreate')} onClick={(e) => {
                  const inp = (e.currentTarget.parentElement as HTMLElement).querySelector('.cn-section-input') as HTMLInputElement;
                  if (inp) addSection(inp.value);
                }}>
                  <Plus width={14} height={14} />
                </button>
              </span>
            )}
          </div>
          <div class="cn-board-search" role="group" aria-label={t('canvas.searchNodes')}>
            <Search width={14} height={14} aria-hidden="true" />
            <input
              ref={searchInputRef}
              class="cn-board-search-input"
              type="search"
              dir="auto"
              value={searchQuery}
              placeholder={t('canvas.searchPlaceholder')}
              aria-label={t('canvas.searchNodes')}
              onInput={(event: any) => {
                setSearchQuery(event.currentTarget.value);
                setSearchIndex(-1);
              }}
              onKeyDown={(event: any) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  navigateSearch(event.shiftKey ? -1 : 1);
                } else if (event.key === 'Escape' && searchQuery) {
                  event.preventDefault();
                  setSearchQuery('');
                  setSearchIndex(-1);
                }
              }}
            />
            {searchQuery && (
              <>
                <span class="cn-search-count" aria-live="polite">
                  {searchResults.length
                    ? activeSearchIndex < 0
                      ? t('canvas.searchResultCount', { count: searchResults.length })
                      : t('canvas.searchPosition', { current: activeSearchIndex + 1, total: searchResults.length })
                    : t('canvas.searchNoResults')}
                </span>
                <button class="cn-search-nav" type="button" aria-label={t('canvas.searchPrevious')} title={t('canvas.searchPrevious')} disabled={!searchResults.length} onClick={() => navigateSearch(-1)}>
                  <ChevronLeft width={14} height={14} />
                </button>
                <button class="cn-search-nav" type="button" aria-label={t('canvas.searchNext')} title={t('canvas.searchNext')} disabled={!searchResults.length} onClick={() => navigateSearch(1)}>
                  <ChevronRight width={14} height={14} />
                </button>
                <button class="cn-search-clear" type="button" aria-label={t('canvas.searchClear')} title={t('canvas.searchClear')} onClick={() => { setSearchQuery(''); setSearchIndex(-1); }}>
                  <X width={13} height={13} />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Selection toolbar (active while a node is selected) */}
      {selected && !readOnly && (
        <div class="cn-selbar">
          {selectedNodes.length > 1 && <span class="cn-selected-count cn-sel-label">{t('canvas.selectedCount', { count: selectedNodes.length })}</span>}
          {selected.type === 'image' ? (
            <>
              <label class="cn-sel-label" for="cn-alt-input">{t('canvas.imageAltLabel')}</label>
              <input
                id="cn-alt-input"
                class="cn-edge-label-input"
                aria-label={t('canvas.imageAltLabel')}
                maxLength={CANVAS_IMAGE_ALT_MAX}
                value={altDraft}
                onPointerDown={(e: any) => e.stopPropagation()}
                onClick={(e: any) => e.stopPropagation()}
                onInput={(e: any) => setAltDraft(e.currentTarget.value)}
                onBlur={commitAlt}
                onKeyDown={(e: any) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  else if (e.key === 'Escape') { setAltDraft(selected.alt ?? ''); e.currentTarget.blur(); }
                }}
              />
              <span class="cn-sel-sep" />
            </>
          ) : (
            <>
          <select
            class="cn-format-select"
            aria-label={t('canvas.fontSize')}
            title={t('canvas.fontSize')}
            value={selectedFontSize ?? 'mixed'}
            onPointerDown={(e: any) => e.stopPropagation()}
            onClick={(e: any) => e.stopPropagation()}
            onChange={(e: any) => patchSelectedText({ fontSize: Number(e.currentTarget.value) })}
          >
            {selectedFontSize === null && <option value="mixed" disabled>{t('canvas.formatMixed')}</option>}
            {CANVAS_FONT_SIZES.map((size) => <option key={size} value={size}>{size}px</option>)}
          </select>
          {!selectedNodes.every((n) => n.type === 'frame') && (
          <div class="cn-text-align" role="group" aria-label={t('canvas.textAlignment')}>
            {([
              { align: 'left', Icon: TextAlignStart, label: t('canvas.alignLeft') },
              { align: 'center', Icon: TextAlignCenter, label: t('canvas.alignCenter') },
              { align: 'right', Icon: TextAlignEnd, label: t('canvas.alignRight') },
            ] as const).map(({ align, Icon, label }) => (
              <button
                key={align}
                class={`cn-align-btn ${selectedTextAlign === align ? 'active' : ''}`}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={selectedTextAlign === align}
                onClick={() => patchSelectedText({ textAlign: align })}
              >
                <Icon width={14} height={14} />
              </button>
            ))}
          </div>
          )}
          {selected.type !== 'text' && (
            <>
              <span class="cn-sel-sep" />
              {COLORS.map((c) => (
                <button
                  key={c}
                  class={`cn-dot c-${c} ${selected.color === c ? 'cn-dot-active' : ''}`}
                  title={t('canvas.colorAria', { color: c })}
                  aria-label={t('canvas.colorAria', { color: c })}
                  aria-pressed={selected.color === c}
                  onClick={() => patchSelectedColor(c)}
                />
              ))}
            </>
          )}
            </>
          )}
          {doc?.sections?.length ? (
            <select
              class="cn-section-select"
              title={t('canvas.moveToSection')}
              aria-label={t('canvas.moveToSectionAria')}
              value={selected.section ?? ''}
              onPointerDown={(e: any) => e.stopPropagation()}
              onClick={(e: any) => e.stopPropagation()}
              onChange={(e: any) => {
                e.stopPropagation();
                patchSelectedSection(e.currentTarget.value || undefined);
              }}
            >
              <option value="">{t('canvas.noSection')}</option>
              {doc.sections.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          ) : null}
          <span class="cn-sel-sep" />
          <button class="cn-tb-btn" title={t('canvas.bringToFront')} aria-label={t('canvas.bringToFront')} onClick={bringToFront}>
            <BringToFront width={14} height={14} />
          </button>
          <button class="cn-tb-btn" title={t('canvas.sendToBack')} aria-label={t('canvas.sendToBack')} onClick={sendToBack}>
            <SendToBack width={14} height={14} />
          </button>
          <button class="cn-tb-btn" title={t('canvas.duplicate')} aria-label={t('canvas.duplicateAria')} onClick={duplicateSelected}>
            <CopyPlus width={14} height={14} />
          </button>
          <button class="cn-tb-btn" title={t('canvas.copy')} aria-label={t('canvas.copyAria')} onClick={copySelected}>
            <Copy width={14} height={14} />
          </button>
          {selected.type !== 'image' && (
            <button
              class="cn-tb-btn"
              title={t('canvas.pushToNotes')}
              aria-label={t('canvas.pushToNotesAria')}
              disabled={pushingNotes}
              onClick={pushSelectionToNotes}
            >
              <ClipboardList width={14} height={14} />
            </button>
          )}
          <button class="cn-tb-btn" title={t('canvas.deleteSelected')} aria-label={t('canvas.deleteSelectedAria')} onClick={removeSelected}>
            <Trash2 width={14} height={14} />
          </button>
        </div>
      )}
      {selEdge && !readOnly && (
        <div class="cn-selbar cn-selbar-edge">
          <span class="cn-sel-label">{t('canvas.selectedArrow')}</span>
          <input
            class="cn-edge-label-input"
            aria-label={t('canvas.edgeLabelAria')}
            placeholder={t('canvas.edgeLabelPlaceholder')}
            maxLength={CANVAS_EDGE_LABEL_MAX}
            value={edgeLabelDraft}
            onInput={(e: any) => setEdgeLabelDraft(e.currentTarget.value)}
            onBlur={commitEdgeLabel}
            onKeyDown={(e: any) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitEdgeLabel();
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                setEdgeLabelDraft(doc?.edges.find((edge) => edge.id === selEdge)?.label ?? '');
                e.currentTarget.blur();
              }
            }}
          />
          <select
            class="cn-format-select"
            aria-label={t('canvas.fontSize')}
            title={t('canvas.fontSize')}
            value={selectedEdgeObj?.labelSize ?? 12}
            onPointerDown={(e: any) => e.stopPropagation()}
            onClick={(e: any) => e.stopPropagation()}
            onChange={(e: any) => patchEdgeLabelSize(Number(e.currentTarget.value))}
          >
            {selectedEdgeObj && selectedEdgeObj.labelSize === undefined && <option value={12} disabled>12px</option>}
            {CANVAS_FONT_SIZES.map((size) => <option key={size} value={size}>{size}px</option>)}
          </select>
          <span class="cn-sel-sep" />
          <button class="cn-tb-btn" title={t('canvas.deleteArrow')} aria-label={t('canvas.deleteArrowAria')} onClick={removeSelected}>
            <Trash2 width={14} height={14} />
          </button>
        </div>
      )}
      {connectFrom && (
        <div class="cn-connecting" role="status">
          <MousePointer2 width={12} height={12} /> {t('canvas.connecting')}
        </div>
      )}

      {/* Add menu */}
      {!readOnly && (
        <div class="cn-add-wrap">
          <div ref={addMenuRef} id="cn-add-menu" role="menu" class={`cn-add-menu ${menuOpen ? 'open' : ''}`}>
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.addNote')} onClick={() => addNode('note')}>
              <StickyNote width={15} height={15} /> {t('canvas.addNote')} <span class="dim">N</span>
            </button>
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.addCard')} onClick={() => addNode('card')}>
              <CheckSquare width={15} height={15} /> {t('canvas.addCard')} <span class="dim">C</span>
            </button>
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.addText')} onClick={() => addNode('text')}>
              <Type width={15} height={15} /> {t('canvas.addText')} <span class="dim">T</span>
            </button>
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.imagePickAria')} disabled={imageReadBusy} onClick={pickImage}>
              <ImageIcon width={15} height={15} /> {t('canvas.addImage')}
            </button>
            {SHAPE_KINDS.map(({ kind, Icon, labelKey }) => (
              <button key={kind} class="cn-add-item" role="menuitem" aria-label={t(labelKey)} onClick={() => addNode('shape', undefined, kind)}>
                <Icon width={15} height={15} /> {t(labelKey)}
              </button>
            ))}
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.addFrame')} onClick={() => addNode('frame')}>
              <Frame width={15} height={15} /> {t('canvas.addFrame')}
            </button>
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.addArrow')} onClick={() => { if (selNode) beginConnect(selNode); setMenuOpen(false); requestAnimationFrame(() => addFabRef.current?.focus()); }}>
              <Link2 width={15} height={15} /> {t('canvas.addArrow')} <span class="dim">L</span>
            </button>
            <button class="cn-add-item" role="menuitem" aria-label={t('canvas.seedFromNotes')} onClick={() => { seedFromNotes(); setMenuOpen(false); requestAnimationFrame(() => addFabRef.current?.focus()); }}>
              <Sparkles width={15} height={15} /> {t('canvas.seedFromNotes')}
            </button>
          </div>
          <button
            ref={addFabRef}
            id="cn-add-fab"
            class="cn-add-fab"
            title={t('canvas.addAria')}
            aria-label={t('canvas.addAria')}
            aria-expanded={menuOpen}
            aria-controls="cn-add-menu"
            aria-haspopup="menu"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <Plus width={18} height={18} />
          </button>
          <input
            ref={imageInputRef}
            type="file"
            class="cn-image-input"
            accept="image/png,image/jpeg,image/webp,image/gif"
            aria-label={t('canvas.imagePickAria')}
            onChange={onImagePicked}
          />
        </div>
      )}

      {/* Right-click context menu */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          class="cn-ctx"
          role="menu"
          aria-label={t('canvas.ctxMenuAria')}
          onContextMenu={(e: any) => {
            e.preventDefault();
            e.stopPropagation();
            closeCtxMenu();
          }}
        >
          {ctxMenu.nodeId ? (
            <>
              {!readOnly && ctxMenuNode?.type !== 'image' && (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { startEdit(ctxMenu.nodeId!); closeCtxMenu(); }}>
                  <Pencil width={14} height={14} /> {t('canvas.ctxEdit')}
                </button>
              )}
              {!readOnly && (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { setSelNodes([ctxMenu.nodeId!]); duplicateSelected(); closeCtxMenu(true); }}>
                  <CopyPlus width={14} height={14} /> {t('canvas.duplicate')} <span class="dim">Ctrl+D</span>
                </button>
              )}
              {!readOnly && (
                <>
                  <button class="cn-ctx-item" role="menuitem" onClick={() => { setSelNodes([ctxMenu.nodeId!]); copySelected(); closeCtxMenu(true); }}>
                    <Copy width={14} height={14} /> {t('canvas.copy')} <span class="dim">Ctrl+C</span>
                  </button>
                  <span class="cn-ctx-sep" />
                  <button class="cn-ctx-item" role="menuitem" onClick={() => { setSelNodes([ctxMenu.nodeId!]); bringToFront(); closeCtxMenu(true); }}>
                    <BringToFront width={14} height={14} /> {t('canvas.bringToFront')}
                  </button>
                  <button class="cn-ctx-item" role="menuitem" onClick={() => { setSelNodes([ctxMenu.nodeId!]); sendToBack(); closeCtxMenu(true); }}>
                    <SendToBack width={14} height={14} /> {t('canvas.sendToBack')}
                  </button>
                  <span class="cn-ctx-sep" />
                  {ctxMenuNode?.type !== 'image' && ctxMenuNode?.type !== 'text' && (
                    <>
                      <span class="cn-ctx-label">{t('canvas.ctxColor')}</span>
                      <span class="cn-ctx-colors">
                        {COLORS.map((c) => (
                          <button key={c} type="button" class={`cn-dot c-${c} ${doc?.nodes.find((n) => n.id === ctxMenu.nodeId)?.color === c ? 'cn-dot-active' : ''}`} aria-label={t('canvas.colorAria', { color: c })} onClick={() => { setColor(ctxMenu.nodeId!, c); closeCtxMenu(true); }} />
                        ))}
                      </span>
                    </>
                  )}
                  {ctxMenuNode?.type === 'shape' && (
                    <>
                      <span class="cn-ctx-sep" />
                      <span class="cn-ctx-label">{t('canvas.addShape')}</span>
                      {SHAPE_KINDS.map(({ kind, Icon, labelKey }) => (
                        <button key={kind} class="cn-ctx-item" role="menuitem" aria-current={ctxMenuNode.shape === kind ? true : undefined} onClick={() => { patchNode(ctxMenu.nodeId!, { shape: kind }); closeCtxMenu(true); }}>
                          <Icon width={14} height={14} /> {t(labelKey)}
                        </button>
                      ))}
                    </>
                  )}
                  {doc?.sections?.length ? (
                    <>
                      <span class="cn-ctx-label">{t('canvas.ctxSection')}</span>
                      <select aria-label={t('canvas.ctxSection')} class="cn-section-select cn-ctx-select" value={doc.nodes.find((n) => n.id === ctxMenu.nodeId)?.section ?? ''} onClick={(e: any) => e.stopPropagation()} onChange={(e: any) => { setNodeSection(ctxMenu.nodeId!, e.currentTarget.value || undefined); closeCtxMenu(true); }}>
                        <option value="">{t('canvas.noSection')}</option>
                        {doc.sections.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </>
                  ) : null}
                  <span class="cn-ctx-sep" />
                  <button class="cn-ctx-item cn-ctx-danger" role="menuitem" onClick={() => { removeNode(ctxMenu.nodeId!); closeCtxMenu(true); }}>
                    <Trash2 width={14} height={14} /> {t('canvas.ctxDeleteNode')}
                  </button>
                </>
              )}
            </>
          ) : ctxMenu.edgeId ? (
            <>
              {!readOnly && (
                <button class="cn-ctx-item cn-ctx-danger" role="menuitem" onClick={() => { removeEdge(ctxMenu.edgeId!); closeCtxMenu(true); }}>
                  <Trash2 width={14} height={14} /> {t('canvas.ctxDeleteArrow')}
                </button>
              )}
            </>
          ) : (
            <>
              {!readOnly && (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { addNode('note', worldFromClient(ctxMenu.x, ctxMenu.y)); closeCtxMenu(); }}>
                  <StickyNote width={14} height={14} /> {t('canvas.addNote')} <span class="dim">N</span>
                </button>
              )}
              {!readOnly && (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { addNode('card', worldFromClient(ctxMenu.x, ctxMenu.y)); closeCtxMenu(); }}>
                  <CheckSquare width={14} height={14} /> {t('canvas.addCard')} <span class="dim">C</span>
                </button>
              )}
              {!readOnly && (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { addNode('text', worldFromClient(ctxMenu.x, ctxMenu.y)); closeCtxMenu(); }}>
                  <Type width={14} height={14} /> {t('canvas.addText')} <span class="dim">T</span>
                </button>
              )}
              {!readOnly && (
                <button class="cn-ctx-item" role="menuitem" aria-label={t('canvas.imagePickAria')} disabled={imageReadBusy} onClick={() => { closeCtxMenu(); pickImage(); }}>
                  <ImageIcon width={14} height={14} /> {t('canvas.addImage')}
                </button>
              )}
              {!readOnly && (
                <>
                  {SHAPE_KINDS.map(({ kind, Icon, labelKey }) => (
                    <button key={kind} class="cn-ctx-item" role="menuitem" aria-label={t(labelKey)} onClick={() => { addNode('shape', worldFromClient(ctxMenu.x, ctxMenu.y), kind); closeCtxMenu(); }}>
                      <Icon width={14} height={14} /> {t(labelKey)}
                    </button>
                  ))}
                </>
              )}
              {!readOnly && (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { addNode('frame', worldFromClient(ctxMenu.x, ctxMenu.y)); closeCtxMenu(); }}>
                  <Frame width={14} height={14} /> {t('canvas.addFrame')}
                </button>
              )}
              {!readOnly && copyRef.current?.nodes.length ? (
                <button class="cn-ctx-item" role="menuitem" onClick={() => { pasteFromClipboard(); closeCtxMenu(true); }}>
                  <ClipboardPaste width={14} height={14} /> {t('canvas.paste')} <span class="dim">Ctrl+V</span>
                </button>
              ) : null}
              <button class="cn-ctx-item" role="menuitem" onClick={() => { fitView(); closeCtxMenu(true); }}>
                <Maximize width={14} height={14} /> {t('canvas.fitAll')}
              </button>
            </>
          )}
        </div>
      )}

      {/* Notice toast */}
      {notice && <div class="cn-notice" role="status" aria-live="polite" aria-atomic="true">{notice}</div>}

      {/* The canvas */}
      <div
        ref={containerRef}
        tabIndex={0}
        class={`canvas-root ${spaceHeld ? 'cn-panning' : ''} ${dropActive && !readOnly ? 'cn-drop-active' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={(e: any) => endDrag(e, true)}
        onDragEnter={onBoardDragEnter}
        onDragOver={onBoardDragOver}
        onDragLeave={onBoardDragLeave}
        onDrop={onBoardDrop}
        onDblClick={onRootDblClick}
        onContextMenu={(e: any) => {
          e.preventDefault();
          e.stopPropagation();
          openCtxMenu(e);
        }}
      >
        <div
          class="cn-world"
          style={`transform: translate3d(${view.x}px, ${view.y}px, 0) scale(${view.z}); transform-origin: 0 0;`}
        >
          {renderEdges()}
          {doc?.nodes.map((n) => {
            if (n.section && collapsedSections.has(n.section)) return null;
            const isSel = selectedNodeIds.has(n.id);
            const isEditing = editing === n.id;
            return (
              <div
                key={n.id}
                tabIndex={0}
                role="group"
                aria-label={t('canvas.nodeAria', {
                  type: n.type === 'card' ? t('canvas.nodeTypeCard') : n.type === 'shape' ? t('canvas.nodeTypeShape') : n.type === 'frame' ? t('canvas.nodeTypeFrame') : n.type === 'text' ? t('canvas.nodeTypeText') : n.type === 'image' ? t('canvas.nodeTypeImage') : t('canvas.nodeTypeNote'),
                  text: n.type === 'image' ? n.alt || t('canvas.nodeActivateAria') : n.text || t('canvas.nodeActivateAria'),
                  done: n.type === 'card' && n.done ? t('canvas.nodeDone') : '',
                })}
                class={`cn-node ${n.type} ${n.type === 'image' ? '' : `c-${n.color ?? 'yellow'}`} ${n.type === 'shape' && n.shape && n.shape !== 'rect' ? `cn-shape-kind cn-shape-${n.shape}` : ''} ${isSel ? 'cn-selected' : ''} ${searchMatchIds.has(n.id) ? 'cn-search-match' : ''} ${activeSearchId === n.id ? 'cn-search-current' : ''} ${connectFrom === n.id ? 'cn-connect-src' : ''} ${connectFrom && connectFrom !== n.id ? 'cn-connectable' : ''}`}
                data-id={n.id}
                style={`left: ${n.x}px; top: ${n.y}px; width: ${n.w}px; height: ${n.h}px; font-size: ${n.type === 'text' ? n.fontSize ?? 18 : n.fontSize ?? 13}px; text-align: ${n.type === 'shape' ? n.align ?? n.textAlign ?? 'start' : n.textAlign ?? 'start'};`}
                onKeyDown={(e) => onNodeKeyDown(e, n)}
              >
                {n.type === 'card' && !isEditing && (
                  <button
                    class={`cn-check ${n.done ? 'done' : ''}`}
                    type="button"
                    title={n.done ? t('canvas.nodeCheckDone') : t('canvas.nodeCheckTodo')}
                    aria-label={n.done ? t('canvas.nodeCheckDone') : t('canvas.nodeCheckTodo')}
                    aria-pressed={n.done}
                    onPointerDown={(e: any) => e.stopPropagation()}
                    onKeyDown={(e: any) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!readOnly) toggleDone(n.id, !n.done);
                    }}
                  >
                    {n.done ? '✓' : ''}
                  </button>
                )}
                {n.type === 'shape' && n.shape && n.shape !== 'rect' && (
                  <div class={`cn-shape-body cn-shape-${n.shape}`} aria-hidden="true" />
                )}
                {n.type === 'shape' && n.shape === 'actor' && (
                  <div class="cn-actor-mark" aria-hidden="true"><User width={72} height={72} /></div>
                )}
                {n.type === 'shape' && (n.shape === 'cloud' || n.shape === 'api' || n.shape === 'queue' || n.shape === 'document') && (
                  <div class="cn-shape-mark" aria-hidden="true">
                    {n.shape === 'cloud' ? <Cloud width={64} height={64} /> : n.shape === 'api' ? <Braces width={64} height={64} /> : n.shape === 'queue' ? <Rows3 width={64} height={64} /> : <FileText width={64} height={64} />}
                  </div>
                )}
                {n.type === 'image' ? (
                  <img class="cn-image" src={n.src} alt={n.alt ?? ''} draggable={false} />
                ) : isEditing ? (
                  <>
                    <textarea
                      class="cn-editor"
                      data-id={n.id}
                      ref={editorRef}
                      value={n.text ?? ''}
                      placeholder={n.type === 'card' ? t('canvas.cardPlaceholder') : n.type === 'frame' ? t('canvas.frameTitlePlaceholder') : t('canvas.notePlaceholder')}
                      onInput={(e: any) => onEditorInput(n.id, e)}
                      onBlur={commitEdit}
                      onKeyDown={onEditorKey}
                      onClick={(e: any) => e.stopPropagation()}
                      onPointerDown={(e: any) => e.stopPropagation()}
                    />
                    <div class="cn-editor-hint" aria-hidden="true">{t('canvas.editorHint')}</div>
                  </>
                ) : (
                  <div class="cn-text">{n.text || <span class="cn-placeholder">{t('canvas.placeholderClickToEdit')}</span>}</div>
                )}
                {!isEditing && !readOnly && n.type !== 'image' && n.type !== 'text' && (
                  <div class="cn-node-colors">
                    {COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        class={`cn-dot s c-${c} ${n.color === c ? 'cn-dot-active' : ''}`}
                        aria-label={t('canvas.colorAria', { color: c })}
                        aria-pressed={n.color === c}
                        onPointerDown={(e: any) => e.stopPropagation()}
                        onKeyDown={(e: any) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setColor(n.id, c);
                        }}
                      />
                    ))}
                  </div>
                )}
                {isSel && !readOnly && (
                  <div
                    class="cn-resize-handle"
                    aria-label={t('canvas.resizeAria')}
                    onPointerDown={(e: any) => {
                      e.stopPropagation();
                      if (readOnly) return;
                      startResize(n.id, e);
                    }}
                  />
                )}
                {isSel && !readOnly && (
                  <div
                    class="cn-port"
                    title={t('canvas.connectPort')}
                    onPointerDown={(e: any) => {
                      e.stopPropagation();
                      if (readOnly) return;
                      beginConnect(n.id);
                    }}
                  />
                )}
              </div>
            );
          })}

        {/* live collaborator cursors (world coords) */}
        {cursors.map((c) => (
          <div
            key={c.id}
            class="cn-peer-cursor"
            style={{ left: c.x, top: c.y, '--pc': c.color } as any}
          >
            <svg width="15" height="19" viewBox="0 0 15 19" aria-hidden="true">
              <path
                d="M1.5 1l11.5 11.5H6.2L3.8 18 1.5 1z"
                fill={c.color}
                stroke="#fff"
                stroke-width="1.2"
              />
            </svg>
            <span class="cn-peer-cursor-name">{c.name}</span>
          </div>
        ))}
        </div>

        {editingEdge && editingEdgeScreen && !readOnly && (
          <input
            ref={edgeEditorRef}
            class="cn-edge-inline-editor"
            type="text"
            aria-label={t('canvas.edgeLabelAria')}
            placeholder={t('canvas.edgeLabelPlaceholder')}
            maxLength={CANVAS_EDGE_LABEL_MAX}
            value={editingEdgeId === selEdge ? edgeLabelDraft : (editingEdge.label ?? '')}
            style={`left: ${editingEdgeScreen.left}px; top: ${editingEdgeScreen.top}px`}
            onPointerDown={(e: any) => e.stopPropagation()}
            onClick={(e: any) => e.stopPropagation()}
            onInput={(e: any) => setEdgeLabelDraft(e.currentTarget.value)}
            onBlur={closeEdgeLabelEdit}
            onKeyDown={(e: any) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeEdgeLabelEdit();
                e.currentTarget.blur();
              }
            }}
          />
        )}

        {minimapOpen && minimapBounds && (
          <button
            class="cn-minimap"
            type="button"
            aria-label={t('canvas.minimapNavigate')}
            title={t('canvas.minimapNavigate')}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={navigateMinimap}
            onPointerDown={(event: any) => {
              event.stopPropagation();
              if (event.button !== 0) return;
              minimapPointerRef.current = event.pointerId;
              event.currentTarget.setPointerCapture(event.pointerId);
              navigateMinimap(event);
            }}
            onPointerMove={(event: any) => {
              if (minimapPointerRef.current !== event.pointerId) return;
              event.stopPropagation();
              navigateMinimap(event);
            }}
            onPointerUp={(event: any) => {
              if (minimapPointerRef.current !== event.pointerId) return;
              event.stopPropagation();
              minimapPointerRef.current = null;
            }}
            onPointerCancel={(event: any) => {
              if (minimapPointerRef.current !== event.pointerId) return;
              event.stopPropagation();
              minimapPointerRef.current = null;
            }}
          >
            <svg viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`} aria-hidden="true">
              {doc?.edges.map((edge) => {
                const from = minimapNodeById?.get(edge.from);
                const to = minimapNodeById?.get(edge.to);
                if (!from || !to) return null;
                return (
                  <line
                    key={edge.id}
                    x1={(from.x + from.w / 2) * minimapScale + minimapOffset.x}
                    y1={(from.y + from.h / 2) * minimapScale + minimapOffset.y}
                    x2={(to.x + to.w / 2) * minimapScale + minimapOffset.x}
                    y2={(to.y + to.h / 2) * minimapScale + minimapOffset.y}
                    class="cn-minimap-edge"
                  />
                );
              })}
              {minimapNodes.map((node) => (
                <rect
                  key={node.id}
                  x={node.x * minimapScale + minimapOffset.x}
                  y={node.y * minimapScale + minimapOffset.y}
                  width={Math.max(node.w * minimapScale, 2.5)}
                  height={Math.max(node.h * minimapScale, 2.5)}
                  class={node.type === 'image' ? 'cn-minimap-node cn-minimap-image' : `cn-minimap-node c-${node.color ?? 'yellow'}`}
                />
              ))}
              {canvasSize.width > 0 && canvasSize.height > 0 && (
                <rect
                  x={-view.x / view.z * minimapScale + minimapOffset.x}
                  y={-view.y / view.z * minimapScale + minimapOffset.y}
                  width={canvasSize.width / view.z * minimapScale}
                  height={canvasSize.height / view.z * minimapScale}
                  class="cn-minimap-viewport"
                />
              )}
            </svg>
          </button>
        )}

        {loaded && doc && doc.nodes.length === 0 && (
          <div
            class="cn-empty"
            role="button"
            tabIndex={0}
            aria-label={t('canvas.addAria')}
            onClick={(e: any) => { if (e.detail > 1) return; if (readOnly) return; placeholderClickAtRef.current = Date.now(); addNode('note', worldFromClient(e.clientX, e.clientY)); }}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (!readOnly) addNode('note');
              }
            }}
          >
            <div class="cn-empty-icon" aria-hidden="true">✸</div>
            <div class="cn-empty-title">{t('canvas.emptyTitle')}</div>
            <div class="cn-empty-sub">{t('canvas.emptySub')}</div>
          </div>
        )}
      </div>

      <ConfirmModal
        open={!!confirmDelSection}
        title={t('canvas.deleteSectionTitle', { name: doc?.sections?.find((s) => s.id === confirmDelSection)?.name ?? '' })}
        message={t('canvas.deleteSectionMessage')}
        confirmLabel={t('canvas.deleteSectionConfirm')}
        danger
        onCancel={() => setConfirmDelSection(null)}
        onConfirm={() => {
          if (confirmDelSection) removeSection(confirmDelSection);
          setConfirmDelSection(null);
        }}
      />
    </div>
  );
}
