/**
 * useCanvasCursors.ts
 * Madar — Live collaborator presence + cursors for the planning canvas.
 *
 * One socket per open board: the canvas room (/ws/projects/:slug/canvas).
 * Inbound it carries the presence roster ({ type:'canvas-roster', users }),
 * peer cursor frames ({ type:'cursor', by, x, y }) and the sync frames
 * ({ type:'canvas-ops' | 'canvas-updated' }) which are forwarded to the
 * board's handlers. Outbound we only ever send throttled world-coordinate
 * cursor frames — the server drops everything else.
 *
 * Returns the (deduped) online peers plus a per-user latest cursor map, and
 * a throttled sendCursor(x, y) in world coordinates.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { wsUrl } from './api';
import type {
  CanvasColor,
  CanvasEdge,
  CanvasNode,
  CanvasNodePatch,
  CanvasOp,
  CanvasSection,
  CanvasShapeKind,
  CanvasTextAlign,
  CanvasUpdatedFrame,
} from './api';

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isCanvasColor = (value: unknown): value is CanvasColor =>
  value === 'yellow' || value === 'blue' || value === 'red' || value === 'green';

const isCanvasTextAlign = (value: unknown): value is CanvasTextAlign =>
  value === 'left' || value === 'center' || value === 'right';

/** Mirrors `CanvasShapeKind` in api.ts (type-only there; ProjectCanvas'
 *  SHAPE_KINDS is component-local and importing it would cycle). */
const CANVAS_SHAPE_KINDS: CanvasShapeKind[] = [
  'rect',
  'database', 'server', 'cloud', 'api', 'queue', 'document', 'actor',
];

const isCanvasShapeKind = (value: unknown): value is CanvasShapeKind =>
  typeof value === 'string' && (CANVAS_SHAPE_KINDS as string[]).includes(value);

const parseCanvasNode = (value: unknown): CanvasNode | null => {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.text !== 'string') return null;
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y)) return null;
  if (!isFiniteNumber(value.w) || !isFiniteNumber(value.h)) return null;
  if (!isCanvasColor(value.color)) return null;
  if (value.type !== 'note' && value.type !== 'card' && value.type !== 'shape' && value.type !== 'frame') return null;
  if (value.section !== undefined && typeof value.section !== 'string') return null;
  if (value.parent !== undefined && typeof value.parent !== 'string') return null;
  if (value.done !== undefined && typeof value.done !== 'boolean') return null;
  if (value.fontSize !== undefined && !isFiniteNumber(value.fontSize)) return null;
  if (value.textAlign !== undefined && !isCanvasTextAlign(value.textAlign)) return null;
  if (value.shape !== undefined && !isCanvasShapeKind(value.shape)) return null;
  if (value.align !== undefined && !isCanvasTextAlign(value.align)) return null;
  if (value.type === 'shape' && !isCanvasShapeKind(value.shape)) return null;
  const node: CanvasNode = {
    id: value.id,
    text: value.text,
    x: value.x,
    y: value.y,
    w: value.w,
    h: value.h,
    color: value.color,
    type: value.type,
  };
  if (typeof value.section === 'string') node.section = value.section;
  if (typeof value.parent === 'string') node.parent = value.parent;
  if (typeof value.done === 'boolean') node.done = value.done;
  if (isFiniteNumber(value.fontSize)) node.fontSize = value.fontSize;
  if (isCanvasTextAlign(value.textAlign)) node.textAlign = value.textAlign;
  if (isCanvasShapeKind(value.shape)) node.shape = value.shape;
  if (isCanvasTextAlign(value.align)) node.align = value.align;
  return node;
};

const parseCanvasNodePatch = (value: unknown): CanvasNodePatch | null => {
  if (!isRecord(value)) return null;
  const patch: CanvasNodePatch = {};
  if (value.text !== undefined) {
    if (typeof value.text !== 'string') return null;
    patch.text = value.text;
  }
  for (const key of ['x', 'y', 'w', 'h', 'fontSize'] as const) {
    if (value[key] !== undefined) {
      if (!isFiniteNumber(value[key])) return null;
      patch[key] = value[key];
    }
  }
  if (value.color !== undefined) {
    if (!isCanvasColor(value.color)) return null;
    patch.color = value.color;
  }
  if (value.done !== undefined) {
    if (typeof value.done !== 'boolean') return null;
    patch.done = value.done;
  }
  if (value.section !== undefined) {
    if (value.section !== null && typeof value.section !== 'string') return null;
    patch.section = value.section;
  }
  if (value.textAlign !== undefined) {
    if (!isCanvasTextAlign(value.textAlign)) return null;
    patch.textAlign = value.textAlign;
  }
  if (value.align !== undefined) {
    if (!isCanvasTextAlign(value.align)) return null;
    patch.align = value.align;
  }
  if (value.shape !== undefined) {
    if (!isCanvasShapeKind(value.shape)) return null;
    patch.shape = value.shape;
  }
  if (value.parent !== undefined) {
    if (value.parent !== null && typeof value.parent !== 'string') return null;
    patch.parent = value.parent;
  }
  if (!Object.keys(patch).length) return null;
  return patch;
};

const parseCanvasEdge = (value: unknown): CanvasEdge | null => {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.from !== 'string' || typeof value.to !== 'string') return null;
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(value.id)) return null;
  if (value.label !== undefined && typeof value.label !== 'string') return null;
  if (value.labelSize !== undefined && !isFiniteNumber(value.labelSize)) return null;
  const edge: CanvasEdge = { id: value.id, from: value.from, to: value.to };
  if (typeof value.label === 'string') edge.label = value.label;
  if (isFiniteNumber(value.labelSize)) edge.labelSize = Math.min(36, Math.max(10, Math.round(value.labelSize)));
  return edge;
};

const parseCanvasSection = (value: unknown): CanvasSection | null => {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.name !== 'string' || !isCanvasColor(value.color)) return null;
  return { id: value.id, name: value.name, color: value.color };
};

const parseCanvasOps = (value: unknown): CanvasOp[] | null => {
  if (!Array.isArray(value)) return null;
  const ops: CanvasOp[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.op !== 'string') return null;
    switch (raw.op) {
      case 'node-add': {
        const node = parseCanvasNode(raw.node);
        if (!node) return null;
        ops.push({ op: 'node-add', node });
        break;
      }
      case 'node-patch': {
        if (typeof raw.id !== 'string') return null;
        const patch = parseCanvasNodePatch(raw.patch);
        if (!patch) return null;
        ops.push({ op: 'node-patch', id: raw.id, patch });
        break;
      }
      case 'node-del':
        if (typeof raw.id !== 'string') return null;
        ops.push({ op: 'node-del', id: raw.id });
        break;
      case 'node-z':
        if (typeof raw.id !== 'string' || (raw.to !== 'front' && raw.to !== 'back')) return null;
        ops.push({ op: 'node-z', id: raw.id, to: raw.to });
        break;
      case 'edge-add': {
        const edge = parseCanvasEdge(raw.edge);
        if (!edge) return null;
        ops.push({ op: 'edge-add', edge });
        break;
      }
      case 'edge-patch': {
        if (typeof raw.id !== 'string') return null;
        if (raw.label !== undefined && raw.label !== null && typeof raw.label !== 'string') return null;
        if (raw.labelSize !== undefined && raw.labelSize !== null && !isFiniteNumber(raw.labelSize)) return null;
        const patch: CanvasOp = raw.labelSize === null
          ? { op: 'edge-patch', id: raw.id, labelSize: null }
          : isFiniteNumber(raw.labelSize)
            ? { op: 'edge-patch', id: raw.id, labelSize: Math.min(36, Math.max(10, Math.round(raw.labelSize))) }
            : { op: 'edge-patch', id: raw.id };
        if (typeof raw.label === 'string' || raw.label === null) (patch as { label?: string | null }).label = raw.label;
        ops.push(patch);
        break;
      }
      case 'edge-del':
        if (typeof raw.id !== 'string') return null;
        ops.push({ op: 'edge-del', id: raw.id });
        break;
      case 'sec-add': {
        const section = parseCanvasSection(raw.section);
        if (!section) return null;
        ops.push({ op: 'sec-add', section });
        break;
      }
      case 'sec-del':
        if (typeof raw.id !== 'string') return null;
        ops.push({ op: 'sec-del', id: raw.id });
        break;
      default:
        return null;
    }
  }
  return ops;
};

const parseCanvasRoster = (value: unknown): CanvasPeer[] => {
  if (!Array.isArray(value)) return [];
  const peers: CanvasPeer[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.username !== 'string') continue;
    const peer: CanvasPeer = { id: raw.id, username: raw.username };
    if (typeof raw.displayName === 'string') peer.displayName = raw.displayName;
    if (typeof raw.avatarExt === 'string') peer.avatarExt = raw.avatarExt;
    peers.push(peer);
  }
  return peers;
};

const parseCanvasUpdated = (value: JsonRecord): CanvasUpdatedFrame | null => {
  const updatedAt = value.updatedAt;
  const nodes = value.nodes;
  const edges = value.edges;
  if (updatedAt !== null && typeof updatedAt !== 'string') return null;
  if (nodes !== undefined && !isNonNegativeInteger(nodes)) return null;
  if (edges !== undefined && !isNonNegativeInteger(edges)) return null;
  const frame: CanvasUpdatedFrame = {
    type: 'canvas-updated',
    updatedAt,
  };
  if (typeof value.by === 'string') frame.by = value.by;
  if (nodes !== undefined) frame.nodes = nodes;
  if (edges !== undefined) frame.edges = edges;
  return frame;
};

export interface CanvasPeer {
  id: string;
  username: string;
  displayName?: string;
  avatarExt?: string;
}

export interface PeerCursor {
  x: number;
  y: number;
  /** Bumped on every move so the CSS ping animation can re-trigger. */
  n: number;
  /** Internal: last-heard timestamp for stale-cursor pruning. */
  at: number;
}

/** Render-ready cursor: merged with the roster for name + stable color. */
export interface PeerCursorView {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
}

/** Distinct, high-contrast pointer colors — assignment is stable per user id. */
const PEER_COLORS = [
  '#f97316', '#0ea5e9', '#22c55e', '#a855f7',
  '#ef4444', '#eab308', '#14b8a6', '#ec4899',
];

export function peerColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return PEER_COLORS[Math.abs(h) % PEER_COLORS.length];
}

/** Own JWT user id — used to keep SELF out of the peer maps. */
function jwtUserId(token: string | null): string {
  if (!token) return '';
  try {
    const b64 = (token.split('.')[1] || '').replace(/-/g, '+').replace(/_/g, '/');
    const payload: unknown = JSON.parse(atob(b64));
    return isRecord(payload) && typeof payload.id === 'string' ? payload.id : '';
  } catch {
    return '';
  }
}

const CURSOR_SEND_INTERVAL_MS = 50;
const CURSOR_STALE_MS = 12_000;

export function useCanvasCursors(
  slug: string,
  handlers: {
    onOps?: (ops: CanvasOp[], by?: string) => void;
    onNudge?: (info: { updatedAt?: string | null; nodes?: number; edges?: number }) => void;
  }
): { peers: CanvasPeer[]; cursors: PeerCursorView[]; sendCursor: (x: number, y: number) => void } {
  const [peers, setPeers] = useState<CanvasPeer[]>([]);
  const [cursors, setCursors] = useState<PeerCursorView[]>([]);

  // Handlers are read through a ref so callers can pass inline closures
  // without re-running the socket effect on every render.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const wsRef = useRef<WebSocket | null>(null);
  const lastSentRef = useRef(0);

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let pruneTimer: number | null = null;

    const cursorsRef = new Map<string, PeerCursor>();
    /** Latest roster (id → peer) so cursors can carry name + identity. */
    const rosterRef = new Map<string, CanvasPeer>();
    const publishCursors = () => {
      const next: PeerCursorView[] = [];
      for (const [id, c] of cursorsRef) {
        const p = rosterRef.get(id);
        next.push({
          id,
          name: p?.displayName || p?.username || '?',
          color: peerColor(id),
          x: c.x,
          y: c.y,
        });
      }
      setCursors(next);
    };

    // Drop cursors of peers that stopped moving / disconnected (the roster
    // removal covers clean exits; this covers tab-kill mid-move).
    pruneTimer = window.setInterval(() => {
      let changed = false;
      const now = Date.now();
      for (const [id, c] of cursorsRef) {
        if (now - c.at > CURSOR_STALE_MS) {
          cursorsRef.delete(id);
          changed = true;
        }
      }
      if (changed) publishCursors();
    }, 5000);

    const connect = () => {
      if (disposed) return;
      try {
        wsRef.current = new WebSocket(wsUrl(`/ws/projects/${encodeURIComponent(slug)}/canvas`));
      } catch {
        reconnectTimer = window.setTimeout(connect, 3000);
        return;
      }
      const ws = wsRef.current;
      ws.onmessage = (event: MessageEvent<string>) => {
        try {
          const parsed: unknown = JSON.parse(event.data);
          if (!isRecord(parsed)) return;
          if (parsed.type === 'canvas-roster') {
            const self = jwtUserId(localStorage.getItem('wsd.token'));
            const users = parseCanvasRoster(parsed.users).filter((user) => user.id !== self);
            setPeers(users);
            rosterRef.clear();
            for (const user of users) rosterRef.set(user.id, user);
            // A departed peer's frozen cursor must go with them.
            const ids = new Set(users.map((user) => user.id));
            let pruned = false;
            for (const id of [...cursorsRef.keys()]) {
              if (!ids.has(id)) { cursorsRef.delete(id); pruned = true; }
            }
            if (pruned) publishCursors();
            return;
          }
          if (parsed.type === 'cursor' && typeof parsed.by === 'string' && isFiniteNumber(parsed.x) && isFiniteNumber(parsed.y)) {
            const prev = cursorsRef.get(parsed.by);
            cursorsRef.set(parsed.by, { x: parsed.x, y: parsed.y, n: (prev?.n ?? 0) + 1, at: Date.now() });
            publishCursors();
            return;
          }
          if (parsed.type === 'canvas-ops') {
            const ops = parseCanvasOps(parsed.ops);
            if (!ops) return;
            handlersRef.current.onOps?.(ops, typeof parsed.by === 'string' ? parsed.by : undefined);
            return;
          }
          if (parsed.type === 'canvas-updated') {
            const frame = parseCanvasUpdated(parsed);
            if (frame) handlersRef.current.onNudge?.(frame);
          }
        } catch { /* ignore malformed */ }
      };
      ws.onclose = () => {
        wsRef.current = null;
        if (!disposed) reconnectTimer = window.setTimeout(connect, 3000);
      };
      ws.onerror = () => {
        try { ws?.close(); } catch { /* noop */ }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pruneTimer !== null) window.clearInterval(pruneTimer);
      const ws = wsRef.current;
      if (ws) {
        ws.onclose = null;
        ws.close();
        wsRef.current = null;
      }
      setPeers([]);
      setCursors([]);
    };
  }, [slug]);

  return {
    peers,
    cursors,
    /** Throttled world-coordinate cursor send (no-op until the socket is open). */
    sendCursor: (x: number, y: number) => {
      const now = Date.now();
      if (now - lastSentRef.current < CURSOR_SEND_INTERVAL_MS) return;
      lastSentRef.current = now;
      try { wsRef.current?.send(JSON.stringify({ type: 'cursor', x, y })); } catch { /* noop */ }
    },
  };
}
