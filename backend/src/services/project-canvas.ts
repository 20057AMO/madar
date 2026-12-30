/**
 * project-canvas.ts
 * Madar — Per-project visual planning canvas stored as JSON under
 * WSD_DATA_DIR/projects/<slug>/canvas.json, next to notes.json.
 *
 * The document is intentionally dumb and portable:
 *   nodes: sticky notes, task cards, shapes and frames at absolute world
 *          coordinates, plus edges: arrows between node ids.
 * The frontend renders pan/zoom/drag on top of this "camera-free" document,
 * so the whole canvas ships as a plain JSON payload (no transforms saved).
 */
import fs from 'fs';
import path from 'path';

import { withFileLock } from './write-queue';
import { invalidateProjectContext } from './project-context';
import { assertSafeStoreSlug } from './project-slug-core';
import { resolveContainedPath, writeContainedFile } from './workspace-paths-core';

const DATA_DIR = process.env.WSD_DATA_DIR || path.join(__dirname, '..', '..', 'data');
const META_DIR = path.join(DATA_DIR, 'projects');
const WORKSPACES_ROOT = process.env.WSD_PROJECTS_DIR || '/workspaces';

/** Derived flat-text board kept in the project workspace so IDE + opencode
 *  agents can read the planning canvas (like WSD_PROJECT.md). A FIXED basename:
 *  no client-supplied name reaches the filesystem through it. */
const CANVAS_MIRROR_FILE = 'WSD_CANVAS.md';

export type CanvasNodeType = 'note' | 'card' | 'shape' | 'frame' | 'text' | 'image';
export type CanvasShapeKind = 'rect' | 'database' | 'server' | 'cloud' | 'api' | 'queue' | 'document' | 'actor';
export type CanvasColor = 'yellow' | 'blue' | 'red' | 'green';
export type CanvasTextAlign = 'left' | 'center' | 'right';

interface CanvasNodeBase {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: CanvasColor;
  /** Optional swimlane/section id this node belongs to. */
  section?: string;
  /** Optional frame id; only frames may own children. */
  parent?: string;
}

export interface CanvasStandardNode extends CanvasNodeBase {
  type: 'note' | 'card';
  done?: boolean;
  fontSize?: number;
  textAlign?: CanvasTextAlign;
}

export interface CanvasShapeNode extends CanvasNodeBase {
  type: 'shape';
  shape: CanvasShapeKind;
  align?: CanvasTextAlign;
  fontSize?: number;
}

export interface CanvasFrameNode extends CanvasNodeBase {
  type: 'frame';
  fontSize?: number;
}

export interface CanvasTextNode extends CanvasNodeBase {
  type: 'text';
  fontSize?: number;
  textAlign?: CanvasTextAlign;
}

export interface CanvasImageNode {
  id: string;
  type: 'image';
  src: string;
  alt?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  section?: string;
  parent?: string;
}

export type CanvasNode = CanvasStandardNode | CanvasShapeNode | CanvasFrameNode | CanvasTextNode | CanvasImageNode;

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
  /** Swatch color for the section header/lane. */
  color: CanvasColor;
}

export interface ProjectCanvas {
  version: 1;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** Optional horizontal swimlanes grouping nodes. */
  sections?: CanvasSection[];
  updatedAt: string | null;
}

export const MAX_NODES = 200;
export const MAX_EDGES = 400;
export const MAX_TEXT = 2000;
export const MAX_SECTIONS = 12;
/** Max ops per live-sync batch (≈ one drag, a marquee delete or a paste). */
export const MAX_OPS = 40;
export const MAX_FRAMES = 24;
export const EDGE_LABEL_MAX = 80;
export const FRAME_DEPTH_MAX = 4;
export const MAX_IMAGE_BYTES = 1_048_576;
export const MAX_IMAGE_DATA_URL = 1_400_000;
export const MAX_IMAGES = 6;
export const MAX_IMAGE_ALT = 120;

// ── Live-sync differential ops ─────────────────────────────────
// Small per-action operations applied atomically to the stored document and
// broadcast to the canvas room, instead of re-uploading the whole board.
export interface CanvasNodePatch {
  text?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: CanvasColor;
  done?: boolean;
  /** null clears the section; a string assigns it. */
  section?: string | null;
  fontSize?: number;
  textAlign?: CanvasTextAlign;
  align?: CanvasTextAlign;
  shape?: CanvasShapeKind;
  alt?: string | null;
  /** null clears the parent; a string reparents to that frame id. */
  parent?: string | null;
}

export type CanvasOp =
  | { op: 'node-add'; node: CanvasNode }
  | { op: 'node-patch'; id: string; patch: CanvasNodePatch }
  | { op: 'node-del'; id: string }
  | { op: 'node-z'; id: string; to: 'front' | 'back' }
  | { op: 'edge-add'; edge: CanvasEdge }
  | { op: 'edge-patch'; id: string; label?: string | null; labelSize?: number | null }
  | { op: 'edge-del'; id: string }
  | { op: 'sec-add'; section: CanvasSection }
  | { op: 'sec-del'; id: string };

export interface ApplyCanvasOpsResult {
  canvas: ProjectCanvas;
  ops: CanvasOp[];
}

const COLORS: CanvasColor[] = ['yellow', 'blue', 'red', 'green'];
const SHAPES: CanvasShapeKind[] = ['database', 'server', 'cloud', 'api', 'queue', 'document', 'actor', 'rect'];
const SHAPE_KIND_ERROR = "shape nodes require shape: 'database' | 'server' | 'cloud' | 'api' | 'queue' | 'document' | 'actor' | 'rect'";
const ALIGNS: CanvasTextAlign[] = ['left', 'center', 'right'];

function canvasFile(slug: unknown): string {
  return path.join(META_DIR, storeKey(slug), 'canvas.json');
}

/**
 * The store key for `<META_DIR>/<key>/canvas.json`.
 *
 * This used to be a bare `replace(/[^a-z0-9._-]+/gi, '')` filter, which KEEPS
 * dots — so `..` survived it untouched and `path.join` then walked one level
 * straight out of `data/projects`. Routes make that unreachable today, because
 * `requireProjectAccess` folds `req.params.slug` before the handler runs, but
 * that is an accident of ROUTING, not containment: one route that forgets the
 * middleware, or any internal caller, turns it into an arbitrary write inside
 * the data dir. `assertSafeStoreSlug` refuses `.`/`..`/separators AND re-proves
 * that the resolved key is strictly inside the store root.
 */
function storeKey(slug: unknown): string {
  return assertSafeStoreSlug(slug, META_DIR);
}

function clampNum(v: unknown, floor: number, ceil: number, dflt: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : dflt;
  return Math.max(floor, Math.min(ceil, n));
}

function normalizeFontSize(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(Math.max(10, Math.min(36, value)));
}

function matchesImageSignature(bytes: Buffer, subtype: string): boolean {
  const head = bytes.subarray(0, 12);
  if (subtype === 'png') {
    return head.length >= 8
      && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
      && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a;
  }
  if (subtype === 'jpeg') {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  if (subtype === 'gif') {
    return head.length >= 6 && (head.toString('ascii', 0, 6) === 'GIF87a' || head.toString('ascii', 0, 6) === 'GIF89a');
  }
  if (subtype === 'webp') {
    return head.length >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

function isImageSrc(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_IMAGE_DATA_URL) return false;
  if (/[<>"']/.test(value)) return false;
  if (/javascript:/i.test(value)) return false;
  const match = value.match(/^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) return false;
  try {
    const payload = match[2].replace(/\s+/g, '');
    if (payload.length === 0) return false;
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload)) return false;
    const bytes = Buffer.from(payload, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return false;
    const normalized = bytes.toString('base64').replace(/=+$/, '');
    const source = payload.replace(/=+$/, '');
    if (normalized !== source) return false;
    if (!matchesImageSignature(bytes, match[1])) return false;
    return true;
  } catch {
    return false;
  }
}

function imageNodeCount(nodes: CanvasNode[]): number {
  let count = 0;
  for (const node of nodes) if (node.type === 'image') count += 1;
  return count;
}

function isNodeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value);
}

function nodeId(raw: unknown, fallback: string): string {
  return isNodeId(raw) ? raw : fallback;
}

function freshId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
}

function plainText(value: string): string {
  return stripControlChars(value).replace(/\s+/g, ' ').trim();
}

function normalizeParent(raw: unknown, strict: boolean): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (isNodeId(raw)) return raw;
  if (strict) throw new Error('parent must be a frame id or null');
  return undefined;
}

function normalizeAlign(raw: unknown, strict: boolean): CanvasTextAlign | undefined {
  if (raw === undefined) return undefined;
  if (ALIGNS.includes(raw as CanvasTextAlign)) return raw as CanvasTextAlign;
  if (strict) throw new Error('align must be left, center or right');
  return undefined;
}

function normalizeEdgeLabel(raw: unknown, strict: boolean): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    if (strict) throw new Error('edge label must be a string or null');
    return undefined;
  }
  const label = stripControlChars(raw).trim();
  if (label.length > EDGE_LABEL_MAX) {
    if (strict) throw new Error(`Edge label too long (max ${EDGE_LABEL_MAX})`);
    return label.slice(0, EDGE_LABEL_MAX);
  }
  return label || undefined;
}

function normalizeSection(raw: unknown): CanvasSection | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    id: nodeId(r.id, freshId('s')),
    name: typeof r.name === 'string' ? r.name.slice(0, 80) : 'Section',
    color: COLORS.includes(r.color as CanvasColor) ? (r.color as CanvasColor) : 'yellow',
  };
}

function normalizeNode(raw: unknown, strict: boolean): CanvasNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawType = r.type;
  const type: CanvasNodeType =
    rawType === 'card' || rawType === 'note' || rawType === 'shape' || rawType === 'frame' || rawType === 'text' || rawType === 'image'
      ? rawType
      : 'note';
  const section = isNodeId(r.section) ? r.section : undefined;
  const parent = normalizeParent(r.parent, strict);
  const fontSize = normalizeFontSize(r.fontSize);
  const align = ALIGNS.includes(r.textAlign as CanvasTextAlign) ? (r.textAlign as CanvasTextAlign) : undefined;
  const id = nodeId(r.id, freshId('n'));
  const x = clampNum(r.x, -100_000, 100_000, 0);
  const y = clampNum(r.y, -100_000, 100_000, 0);
  const w = clampNum(r.w, 60, 900, 220);
  const defaultH = type === 'card' ? 120 : type === 'text' ? 64 : type === 'image' ? 180 : 100;
  const h = clampNum(r.h, 40, 900, defaultH);
  const color = COLORS.includes(r.color as CanvasColor) ? (r.color as CanvasColor) : 'yellow';
  const text = typeof r.text === 'string' ? r.text.slice(0, MAX_TEXT) : '';

  if (type === 'image') {
    if (!isImageSrc(r.src)) {
      if (strict) throw new Error('image nodes require a valid image data URL');
      return null;
    }
    const alt = typeof r.alt === 'string' ? stripControlChars(r.alt).trim().slice(0, MAX_IMAGE_ALT) : '';
    return {
      id,
      type: 'image',
      src: r.src,
      ...(alt ? { alt } : {}),
      x,
      y,
      w,
      h,
      ...(section ? { section } : {}),
      ...(parent ? { parent } : {}),
    };
  }

  const base: CanvasNodeBase = {
    id,
    text,
    x,
    y,
    w,
    h,
    color,
    ...(section ? { section } : {}),
    ...(parent ? { parent } : {}),
  };

  if (type === 'frame') return { ...base, type: 'frame', ...(fontSize !== undefined ? { fontSize } : {}) };
  if (type === 'shape') {
    const shape = r.shape;
    if (!SHAPES.includes(shape as CanvasShapeKind)) {
      if (strict) throw new Error(SHAPE_KIND_ERROR);
      const coercedAlign = normalizeAlign(r.align, false);
      return { ...base, type: 'shape', shape: 'rect', ...(coercedAlign ? { align: coercedAlign } : {}), ...(fontSize !== undefined ? { fontSize } : {}) };
    }
    const shapeAlign = normalizeAlign(r.align, strict);
    return { ...base, type: 'shape', shape: shape as CanvasShapeKind, ...(shapeAlign ? { align: shapeAlign } : {}), ...(fontSize !== undefined ? { fontSize } : {}) };
  }
  if (type === 'text') {
    return {
      ...base,
      type: 'text',
      ...(fontSize !== undefined ? { fontSize } : {}),
      ...(align ? { textAlign: align } : {}),
    };
  }
  return {
    ...base,
    type,
    done: r.done === true,
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...(align ? { textAlign: align } : {}),
  };
}

function normalizeEdge(raw: unknown, ids: Set<string>, strict: boolean): CanvasEdge | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const from = typeof r.from === 'string' ? r.from : '';
  const to = typeof r.to === 'string' ? r.to : '';
  if (!ids.has(from) || !ids.has(to) || from === to) return null;
  const label = normalizeEdgeLabel(r.label, strict);
  const labelSize = normalizeFontSize(r.labelSize);
  return { id: nodeId(r.id, freshId('e')), from, to, ...(label ? { label } : {}), ...(labelSize !== undefined ? { labelSize } : {}) };
}

function emptyCanvas(): ProjectCanvas {
  return { version: 1, nodes: [], edges: [], updatedAt: null };
}

function centerInside(child: CanvasNode, frame: CanvasFrameNode): boolean {
  const cx = child.x + child.w / 2;
  const cy = child.y + child.h / 2;
  return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h;
}

function parentChainValid(start: CanvasNode, byId: Map<string, CanvasNode>): boolean {
  let current = start;
  let depth = 0;
  const seen = new Set<string>([start.id]);
  while (current.parent) {
    if (depth >= FRAME_DEPTH_MAX) return false;
    if (seen.has(current.parent)) return false;
    const parent = byId.get(current.parent);
    if (!parent || parent.type !== 'frame' || !centerInside(current, parent)) return false;
    seen.add(parent.id);
    current = parent;
    depth += 1;
  }
  return true;
}

function nodeMap(nodes: CanvasNode[]): Map<string, CanvasNode> {
  const map = new Map<string, CanvasNode>();
  for (const node of nodes) if (!map.has(node.id)) map.set(node.id, node);
  return map;
}

function assertParentGraph(nodes: CanvasNode[]): void {
  const byId = nodeMap(nodes);
  for (const node of nodes) {
    if (node.parent && !parentChainValid(node, byId)) throw new Error('Invalid canvas parent graph');
  }
}

function sanitizeParentGraph(nodes: CanvasNode[]): void {
  let changed = true;
  for (let pass = 0; pass <= nodes.length && changed; pass += 1) {
    changed = false;
    const byId = nodeMap(nodes);
    for (const node of nodes) {
      if (node.parent && !parentChainValid(node, byId)) {
        delete node.parent;
        changed = true;
      }
    }
  }
}

function countFrames(nodes: CanvasNode[]): number {
  return nodes.reduce((n, node) => (node.type === 'frame' ? n + 1 : n), 0);
}

function assertFrameCap(nodes: CanvasNode[]): void {
  if (countFrames(nodes) > MAX_FRAMES) throw new Error(`Too many canvas frames (max ${MAX_FRAMES})`);
}

function reparentChildrenOfFrame(nodes: CanvasNode[], deleted: CanvasFrameNode): CanvasOp[] {
  const byId = nodeMap(nodes);
  const grandparent = deleted.parent ? byId.get(deleted.parent) : undefined;
  const ops: CanvasOp[] = [];
  for (const node of nodes) {
    if (node.id === deleted.id || node.parent !== deleted.id) continue;
    let parent: string | undefined;
    if (grandparent && grandparent.type === 'frame') {
      const candidate: CanvasNode = { ...node, parent: grandparent.id };
      if (parentChainValid(candidate, byId)) parent = grandparent.id;
    }
    if (parent) node.parent = parent;
    else delete node.parent;
    ops.push({ op: 'node-patch', id: node.id, patch: { parent: parent ?? null } });
  }
  return ops;
}

export function loadCanvas(slug: unknown): ProjectCanvas {
  const file = canvasFile(slug);
  if (!fs.existsSync(file)) return emptyCanvas();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rawNodes = Array.isArray(raw?.nodes) ? (raw.nodes as unknown[]) : [];
    const rawEdges = Array.isArray(raw?.edges) ? (raw.edges as unknown[]) : [];
    const nodes: CanvasNode[] = [];
    let frames = 0;
    let images = 0;
    for (const n of rawNodes) {
      if (nodes.length >= MAX_NODES) break;
      const node = normalizeNode(n, false);
      if (!node) continue;
      if (node.type === 'frame') {
        if (frames >= MAX_FRAMES) continue;
        frames += 1;
      }
      if (node.type === 'image') {
        if (images >= MAX_IMAGES) continue;
        images += 1;
      }
      nodes.push(node);
    }
    sanitizeParentGraph(nodes);
    const ids = new Set(nodes.map((n) => n.id));
    const rawSections = Array.isArray(raw?.sections) ? (raw.sections as unknown[]) : [];
    const sections: CanvasSection[] = [];
    for (const s of rawSections) {
      if (sections.length >= MAX_SECTIONS) break;
      const section = normalizeSection(s);
      if (section) sections.push(section);
    }
    const sectionIds = new Set(sections.map((s) => s.id));
    // Drop section refs whose section is missing (lean + never dangling).
    for (const n of nodes) if (n.section && !sectionIds.has(n.section)) delete n.section;
    const edges: CanvasEdge[] = [];
    const seenEdges = new Set<string>();
    for (const e of rawEdges) {
      if (edges.length >= MAX_EDGES) break;
      const edge = normalizeEdge(e, ids, false);
      if (!edge) continue;
      // Dedupe (same rule as save): legacy docs may hold a repeated pair.
      const key = `${edge.from}>${edge.to}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      edges.push(edge);
    }
    return {
      version: 1,
      nodes,
      edges,
      ...(sections.length ? { sections } : {}),
      updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    };
  } catch {
    /* corrupt canvas — treat as empty */
    return emptyCanvas();
  }
}

export function saveCanvas(slug: unknown, input: unknown): ProjectCanvas {
  const clean = storeKey(slug);
  return withFileLock(`canvas:${clean}`, () => {
    if (!input || typeof input !== 'object') {
      throw new Error('Body must be { nodes: [...], edges: [...] }');
    }
    const r = input as Record<string, unknown>;
    if (!Array.isArray(r.nodes) || !Array.isArray(r.edges)) {
      throw new Error('Body must be { nodes: [...], edges: [...] }');
    }
    const rawNodes = r.nodes as unknown[];
    const rawEdges = r.edges as unknown[];
    const rawSections = Array.isArray(r.sections) ? (r.sections as unknown[]) : [];
    if (rawNodes.length > MAX_NODES) throw new Error(`Too many canvas nodes (max ${MAX_NODES})`);
    if (rawEdges.length > MAX_EDGES) throw new Error(`Too many canvas edges (max ${MAX_EDGES})`);
    if (rawSections.length > MAX_SECTIONS) throw new Error(`Too many canvas sections (max ${MAX_SECTIONS})`);
    if (rawNodes.filter((n) => !!n && typeof n === 'object' && (n as Record<string, unknown>).type === 'frame').length > MAX_FRAMES) {
      throw new Error(`Too many canvas frames (max ${MAX_FRAMES})`);
    }
    if (rawNodes.filter((n) => !!n && typeof n === 'object' && (n as Record<string, unknown>).type === 'image').length > MAX_IMAGES) {
      throw new Error(`Too many canvas images (max ${MAX_IMAGES})`);
    }
    const nodes: CanvasNode[] = [];
    for (const raw of rawNodes) {
      const n = normalizeNode(raw, true);
      if (n) nodes.push(n);
    }
    assertFrameCap(nodes);
    if (imageNodeCount(nodes) > MAX_IMAGES) throw new Error(`Too many canvas images (max ${MAX_IMAGES})`);
    assertParentGraph(nodes);
    const ids = new Set(nodes.map((n) => n.id));
    const sections: CanvasSection[] = [];
    for (const raw of rawSections) {
      const s = normalizeSection(raw);
      if (s) sections.push(s);
    }
    const sectionIds = new Set(sections.map((s) => s.id));
    for (const n of nodes) if (n.section && !sectionIds.has(n.section)) delete n.section;
    const edges: CanvasEdge[] = [];
    const seenEdges = new Set<string>();
    for (const raw of rawEdges) {
      const e = normalizeEdge(raw, ids, true);
      if (!e) continue;
      // Dedupe: one arrow per direction — the same from→to pair twice is an
      // invisible double edge that renders identical hit-testing twice.
      const key = `${e.from}>${e.to}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      edges.push(e);
    }
    const doc: ProjectCanvas = {
      version: 1,
      nodes,
      edges,
      ...(sections.length ? { sections } : {}),
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(canvasFile(clean)), { recursive: true });
    fs.writeFileSync(canvasFile(clean), JSON.stringify(doc, null, 2), 'utf8');
    refreshCanvasMirror(clean);
    invalidateProjectContext(clean);
    return doc;
  });
}

/**
 * Apply a batch of live-sync ops to the stored board atomically (same file
 * lock as saveCanvas) and return both the resulting document and the exact
 * ops that were applied. Normalization is the single source of truth: every
 * op is coerced through normalizeNode / normalizeEdge / normalizeSection, so
 * an op stream can never store a shape a full save couldn't. The returned
 * ops are what subscribers must replay — never the client's raw input. Rules:
 *   - no-ops (duplicate adds, unknown-id patches/deletes/z/patches) are
 *     omitted from the returned list — resends stay idempotent.
 *   - generated reparenting ops follow the node-del that caused them.
 *   - empty batches throw (the route turns that into a 400).
 *   - unknown op kinds throw (fail loud, never guess).
 */
export function applyCanvasOps(slug: unknown, rawOps: unknown): ApplyCanvasOpsResult {
  const clean = storeKey(slug);
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    throw new Error('Body must be { ops: [...] } with at least one op');
  }
  if (rawOps.length > MAX_OPS) throw new Error(`Too many ops (max ${MAX_OPS})`);

  return withFileLock(`canvas:${clean}`, () => {
    const doc = loadCanvas(clean);
    const sections: CanvasSection[] = [...(doc.sections ?? [])];
    const sectionIds = new Set(sections.map((s) => s.id));
    const appliedOps: CanvasOp[] = [];

    for (const raw of rawOps) {
      if (!raw || typeof raw !== 'object') throw new Error('Every op must be an object');
      const r = raw as Record<string, unknown>;
      switch (r.op) {
        case 'node-add': {
          const n = normalizeNode(r.node, true);
          if (!n) throw new Error('node-add: invalid node');
          if (n.section && !sectionIds.has(n.section)) delete n.section;
          if (doc.nodes.some((x) => x.id === n.id)) continue;
          if (doc.nodes.length >= MAX_NODES) throw new Error(`Too many canvas nodes (max ${MAX_NODES})`);
          if (n.type === 'frame' && countFrames(doc.nodes) >= MAX_FRAMES) {
            throw new Error(`Too many canvas frames (max ${MAX_FRAMES})`);
          }
          if (n.type === 'image' && imageNodeCount(doc.nodes) >= MAX_IMAGES) {
            throw new Error(`Too many canvas images (max ${MAX_IMAGES})`);
          }
          doc.nodes.push(n);
          appliedOps.push({ op: 'node-add', node: { ...n } });
          break;
        }
        case 'node-patch': {
          const id = nodeId(r.id, '');
          if (!id) throw new Error('node-patch: missing id');
          const target = doc.nodes.find((n) => n.id === id);
          if (!target) continue;
          const p = r.patch && typeof r.patch === 'object' ? (r.patch as Record<string, unknown>) : {};
          const applied: CanvasNodePatch = {};
          if (p.text !== undefined && target.type !== 'image') {
            target.text = typeof p.text === 'string' ? p.text.slice(0, MAX_TEXT) : '';
            applied.text = target.text;
          }
          if (p.x !== undefined) {
            target.x = clampNum(p.x, -100_000, 100_000, target.x);
            applied.x = target.x;
          }
          if (p.y !== undefined) {
            target.y = clampNum(p.y, -100_000, 100_000, target.y);
            applied.y = target.y;
          }
          if (p.w !== undefined) {
            target.w = clampNum(p.w, 60, 900, target.w);
            applied.w = target.w;
          }
          if (p.h !== undefined) {
            target.h = clampNum(p.h, 40, 900, target.h);
            applied.h = target.h;
          }
          if (p.color !== undefined && COLORS.includes(p.color as CanvasColor) && target.type !== 'image') {
            target.color = p.color as CanvasColor;
            applied.color = target.color;
          }
          if (p.done !== undefined && (target.type === 'note' || target.type === 'card')) {
            target.done = p.done === true;
            applied.done = target.done;
          }
          const fontSize = normalizeFontSize(p.fontSize);
          if (fontSize !== undefined && (target.type === 'note' || target.type === 'card' || target.type === 'text' || target.type === 'shape' || target.type === 'frame')) {
            target.fontSize = fontSize;
            applied.fontSize = fontSize;
          }
          if (ALIGNS.includes(p.textAlign as CanvasTextAlign) && (target.type === 'note' || target.type === 'card' || target.type === 'text')) {
            target.textAlign = p.textAlign as CanvasTextAlign;
            applied.textAlign = target.textAlign;
          }
          if (p.align !== undefined && target.type === 'shape') {
            target.align = normalizeAlign(p.align, true);
            applied.align = target.align;
          }
          if (p.shape !== undefined && target.type === 'shape') {
            if (!SHAPES.includes(p.shape as CanvasShapeKind)) throw new Error(SHAPE_KIND_ERROR);
            target.shape = p.shape as CanvasShapeKind;
            applied.shape = target.shape;
          }
          if (p.alt !== undefined && target.type === 'image') {
            const alt = typeof p.alt === 'string' ? stripControlChars(p.alt).trim().slice(0, MAX_IMAGE_ALT) : '';
            if (alt) target.alt = alt;
            else delete target.alt;
            applied.alt = alt || null;
          }
          if (p.section !== undefined) {
            if (isNodeId(p.section) && sectionIds.has(p.section)) target.section = p.section;
            else delete target.section;
            applied.section = target.section ?? null;
          }
          if (p.parent !== undefined) {
            if (p.parent === null) {
              delete target.parent;
              applied.parent = null;
            } else if (isNodeId(p.parent)) {
              target.parent = p.parent;
              applied.parent = p.parent;
            } else {
              throw new Error('node-patch: invalid parent');
            }
          }
          if (Object.keys(applied).length > 0) {
            appliedOps.push({ op: 'node-patch', id, patch: applied });
          }
          break;
        }
        case 'node-del': {
          const id = nodeId(r.id, '');
          if (!id) throw new Error('node-del: missing id');
          const victim = doc.nodes.find((n) => n.id === id);
          const before = doc.nodes.length;
          doc.nodes = doc.nodes.filter((n) => n.id !== id);
          if (doc.nodes.length !== before) {
            appliedOps.push({ op: 'node-del', id });
            // Cascade: edges died with their node (same contract as PUT).
            if (victim?.type === 'frame') {
              appliedOps.push(...reparentChildrenOfFrame(doc.nodes, victim));
            }
            doc.edges = doc.edges.filter((e) => e.from !== id && e.to !== id);
          }
          break;
        }
        case 'node-z': {
          const id = nodeId(r.id, '');
          if (!id) throw new Error('node-z: missing id');
          if (r.to !== 'front' && r.to !== 'back') throw new Error('node-z: to must be front or back');
          const index = doc.nodes.findIndex((n) => n.id === id);
          if (index < 0) continue;
          const [moved] = doc.nodes.splice(index, 1);
          if (r.to === 'front') doc.nodes.push(moved);
          else doc.nodes.unshift(moved);
          appliedOps.push({ op: 'node-z', id, to: r.to });
          break;
        }
        case 'edge-add': {
          const e = normalizeEdge(r.edge, new Set(doc.nodes.map((n) => n.id)), true);
          if (!e) throw new Error('edge-add: invalid edge (missing endpoints?)');
          if (doc.edges.some((x) => x.from === e.from && x.to === e.to)) continue;
          if (doc.edges.length >= MAX_EDGES) throw new Error(`Too many canvas edges (max ${MAX_EDGES})`);
          doc.edges.push(e);
          appliedOps.push({ op: 'edge-add', edge: { ...e } });
          break;
        }
        case 'edge-patch': {
          const id = nodeId(r.id, '');
          if (!id) throw new Error('edge-patch: missing id');
          const target = doc.edges.find((e) => e.id === id);
          if (!target) continue;
          const hasLabel = Object.prototype.hasOwnProperty.call(r, 'label');
          const hasLabelSize = Object.prototype.hasOwnProperty.call(r, 'labelSize');
          if (!hasLabel && !hasLabelSize) break;
          const appliedEdgePatch: Extract<CanvasOp, { op: 'edge-patch' }> = { op: 'edge-patch', id };
          if (hasLabel) {
            const label = normalizeEdgeLabel(r.label, true);
            if (label) target.label = label;
            else delete target.label;
            appliedEdgePatch.label = label ?? null;
          }
          if (hasLabelSize && r.labelSize !== undefined) {
            if (r.labelSize === null) {
              delete target.labelSize;
              appliedEdgePatch.labelSize = null;
            } else {
              const labelSize = normalizeFontSize(r.labelSize);
              if (labelSize !== undefined) {
                target.labelSize = labelSize;
                appliedEdgePatch.labelSize = labelSize;
              }
            }
          }
          if ('label' in appliedEdgePatch || 'labelSize' in appliedEdgePatch) {
            appliedOps.push(appliedEdgePatch);
          }
          break;
        }
        case 'edge-del': {
          const id = nodeId(r.id, '');
          if (!id) throw new Error('edge-del: missing id');
          const before = doc.edges.length;
          doc.edges = doc.edges.filter((e) => e.id !== id);
          if (doc.edges.length !== before) appliedOps.push({ op: 'edge-del', id });
          break;
        }
        case 'sec-add': {
          const s = normalizeSection(r.section);
          if (!s) throw new Error('sec-add: invalid section');
          if (sectionIds.has(s.id)) continue;
          if (sections.length >= MAX_SECTIONS) throw new Error(`Too many canvas sections (max ${MAX_SECTIONS})`);
          sections.push(s);
          sectionIds.add(s.id);
          appliedOps.push({ op: 'sec-add', section: { ...s } });
          break;
        }
        case 'sec-del': {
          const id = nodeId(r.id, '');
          if (!id) throw new Error('sec-del: missing id');
          if (sectionIds.delete(id)) {
            appliedOps.push({ op: 'sec-del', id });
            for (let i = sections.length - 1; i >= 0; i -= 1) {
              if (sections[i].id === id) sections.splice(i, 1);
            }
            for (const n of doc.nodes) {
              if (n.section === id) delete n.section;
            }
          }
          break;
        }
        default:
          throw new Error(`Unknown canvas op: ${String(r.op)}`);
      }
    }

    assertFrameCap(doc.nodes);
    assertParentGraph(doc.nodes);

    const next: ProjectCanvas = {
      version: 1,
      nodes: doc.nodes,
      edges: doc.edges,
      ...(sections.length ? { sections } : {}),
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(canvasFile(clean)), { recursive: true });
    fs.writeFileSync(canvasFile(clean), JSON.stringify(next, null, 2), 'utf8');
    refreshCanvasMirror(clean);
    invalidateProjectContext(clean);
    return { canvas: next, ops: appliedOps };
  });
}

/**
 * Keep a flat-text copy of the planning board in the project workspace
 * (WSD_CANVAS.md, next to WSD_PROJECT.md) so the IDE and opencode agents
 * see the canvas. Best-effort: an empty board removes the stale mirror, a
 * missing workspace leaves nothing behind, and failures never break a save.
 *
 * SECURITY — this is a WRITE into the project workspace, and the earlier
 * `path.join(WORKSPACES_ROOT, clean, CANVAS_MIRROR_FILE)` + `writeFileSync`
 * was a deterministic arbitrary write for any editor. The name is a FIXED
 * basename (no client input reaches it, and that part is still true), but a
 * fixed name is a name an attacker can OCCUPY: an editor has root inside their
 * own project container with the workspace bind-mounted, so `ln -s
 * /app/data/jwt.secret WSD_CANVAS.md` makes every board save overwrite that
 * file THROUGH the link. Chain to host RCE: overwrite the signing secret,
 * restart, forge any admin JWT, `POST /api/embed/session`, and get root code
 * execution beside `/var/run/docker.sock`.
 *
 * So the mirror is written through the shared primitive's LINK-FREE open
 * (kernel `O_NOFOLLOW` + a descriptor), not through a path-following write.
 * The empty-board `unlink` needs no such guard: it removes the link ITSELF and
 * never traverses it, which is the same rule delete follows everywhere else.
 */
export function refreshCanvasMirror(slug: unknown): void {
  try {
    const clean = storeKey(slug);
    // Prove the workspace dir itself is real and inside the root before any
    // mirror work; a missing workspace simply means there is nothing to mirror.
    resolveContainedPath(WORKSPACES_ROOT, clean, '', { mustExist: true });
    const text = formatCanvasForContext(clean, 500_000); // no practical limit for the mirror file
    if (!text) {
      try {
        const stale = resolveContainedPath(WORKSPACES_ROOT, clean, CANVAS_MIRROR_FILE, {
          mustExist: false,
          allowLinkLeaf: true,
        });
        fs.unlinkSync(stale);
      } catch {
        /* nothing mirrored yet */
      }
      return;
    }
    const header =
      `# WSD Project Canvas\n\n` +
      `> Planning-board snapshot (canvas.json). Auto-overwritten by Madar on every board save.\n\n` +
      text;
    writeContainedFile(WORKSPACES_ROOT, clean, CANVAS_MIRROR_FILE, header, {
      mode: 'upsert',
      invalidMessage: 'Invalid canvas mirror path',
    });
  } catch (err: any) {
    // Best-effort by contract, but never SILENT: one observed mirror-less save
    // (200 on the PUT, 404 on the mirror read) was undiagnosable without the
    // reason. Log it server-side; the save still succeeds either way.
    console.warn(`[canvas] mirror refresh failed for '${String(slug)}':`, err?.code || err?.message || err);
  }
}

/** Cheap change-detector for the context cache: mtime+size of canvas.json. */
export function canvasSignature(slug: unknown): string {
  try {
    const st = fs.statSync(canvasFile(slug));
    return `${Math.round(st.mtimeMs)}:${st.size}`;
  } catch {
    return '';
  }
}

/** Node-count for the 'all' project brief (no canvas / empty board → 0). */
export function canvasNodeCount(slug: unknown): number {
  try {
    return loadCanvas(slug).nodes.length;
  } catch {
    return 0;
  }
}

/**
 * Compact planning-canvas summary for the AI context block — flat text of
 * every sticky note, task card, shape and frame, done cards counted. Empty
 * canvases return ''.
 */
export function formatCanvasForContext(slug: unknown, maxChars: number = 1500): string {
  const { nodes, sections } = loadCanvas(slug);
  const byId = nodeMap(nodes);
  const secName = (id?: string) => sections?.find((s) => s.id === id)?.name;
  const parentMarker = (id?: string) => {
    const parent = id ? byId.get(id) : undefined;
    const title = parent && 'text' in parent ? plainText(parent.text) : '';
    return title ? ` in ${title}` : '';
  };
  const lines: string[] = [];
  for (const n of nodes) {
    const sec = n.section && secName(n.section) ? ` [${secName(n.section)}]` : '';
    if (n.type === 'image') {
      lines.push(`- [image]${sec} ${plainText(n.alt || '') || '(image)'}${parentMarker(n.parent)}`);
      continue;
    }
    const clean = plainText(n.text);
    if (!clean) continue;
    if (n.type === 'shape') {
      lines.push(`- [shape:${n.shape}]${sec} ${clean}${parentMarker(n.parent)}`);
    } else if (n.type === 'frame') {
      lines.push(`- [frame: ${clean}]${sec}${parentMarker(n.parent)}`);
    } else if (n.type === 'text') {
      lines.push(`- [text]${sec} ${clean}${parentMarker(n.parent)}`);
    } else {
      lines.push(`- [${n.type === 'card' ? (n.done ? 'done' : 'task') : 'note'}]${sec} ${clean}${parentMarker(n.parent)}`);
    }
  }
  if (!lines.length) return '';
  const doneCount = nodes.filter((n) => n.type === 'card' && n.done).length;
  let text = `[Planning canvas]\n${lines.join('\n')}`;
  if (doneCount > 0) text += `\n(${doneCount} completed card(s))`;
  text = text.slice(0, maxChars).trimEnd();
  return `${text}\n`;
}
