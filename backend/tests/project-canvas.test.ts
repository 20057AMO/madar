import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';
import { req, reqAuth, uniqueId, initTestAuth, signTestToken, JWT_SECRET, API_URL } from './helpers.ts';
import type { CanvasNode, CanvasShapeKind, ProjectCanvas } from '../src/services/project-canvas.ts';

register(new URL('./ts-ext-resolve.mjs', import.meta.url).href);

const {
  applyCanvasOps,
  formatCanvasForContext,
  loadCanvas,
  saveCanvas,
  EDGE_LABEL_MAX,
  MAX_EDGES,
  MAX_FRAMES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DATA_URL,
  MAX_IMAGES,
  MAX_NODES,
  MAX_SECTIONS,
  MAX_TEXT,
} = await import('../src/services/project-canvas.ts');

/**
 * Project canvas (visual planning): fresh empty doc, PUT/GET roundtrip with
 * positions/colors/text formatting/done preserved, junk normalization + numeric clamps,
 * payload 400s (missing arrays / over caps / non-object), access control
 * (member viewer read-only, editor writes, non-member viewer 403), canvasEditedAt on
 * the project list, and the pure context formatter.
 */

const createdSlugs: string[] = [];

const node = (id: string, text: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  type: 'note',
  text,
  x: 40,
  y: 80,
  w: 220,
  h: 100,
  color: 'yellow',
  ...over,
});

const edge = (id: string, from: string, to: string, label?: string) => ({
  id,
  from,
  to,
  ...(label !== undefined ? { label } : {}),
});

const shapeNode = (
  id: string,
  text: string,
  kind: CanvasShapeKind = 'rect',
  over: Record<string, unknown> = {}
): any => ({
  id,
  type: 'shape',
  shape: kind,
  text,
  x: 40,
  y: 80,
  w: 220,
  h: 100,
  color: 'blue',
  ...over,
});

const frameNode = (id: string, text: string, over: Record<string, unknown> = {}): any => ({
  id,
  type: 'frame',
  text,
  x: 0,
  y: 0,
  w: 600,
  h: 400,
  color: 'blue',
  ...over,
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const WEBP_SIG = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
const dataUrl = (mime: string, bytes: Buffer): string =>
  `data:image/${mime};base64,${bytes.toString('base64')}`;
const pngSrc = (bytes = 'canvas-fixture-png'): string =>
  dataUrl('png', Buffer.concat([PNG_SIG, Buffer.from(bytes)]));
const jpegSrc = (bytes = 'canvas-fixture-jpeg'): string =>
  dataUrl('jpeg', Buffer.concat([JPEG_SIG, Buffer.from(bytes)]));
const gifSrc = (bytes = 'canvas-fixture-gif', version: 'GIF87a' | 'GIF89a' = 'GIF89a'): string =>
  dataUrl('gif', Buffer.concat([Buffer.from(version, 'ascii'), Buffer.from(bytes)]));
const webpSrc = (bytes = 'canvas-fixture-webp'): string =>
  dataUrl('webp', Buffer.concat([WEBP_SIG, Buffer.from(bytes)]));

const imageNode = (id: string, src: string = pngSrc(), over: Record<string, unknown> = {}): any => ({
  id,
  type: 'image',
  src,
  alt: 'Fixture image',
  x: 40,
  y: 80,
  w: 240,
  h: 160,
  ...over,
});

const textNode = (id: string, text: string, over: Record<string, unknown> = {}): any => ({
  id,
  type: 'text',
  text,
  x: 40,
  y: 80,
  w: 260,
  h: 64,
  color: 'blue',
  ...over,
});

const canvasDoc = (nodes: CanvasNode[], edges = []): ProjectCanvas => ({
  version: 1,
  nodes,
  edges,
  updatedAt: null,
});

async function api(method: string, urlPath: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await reqAuth(method, urlPath, body);
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* no body */
  }
  return { status: res.status, json };
}

const DOCKER_SKIP = process.env.WSD_TEST_DOCKER === '1' ? false : 'requires WSD_TEST_DOCKER=1 (real Docker container)';

describe('Project canvas (real Docker)', { skip: DOCKER_SKIP }, () => {
before(async () => {
  await initTestAuth();
});

after(async () => {
  for (const slug of createdSlugs) {
    try {
      await reqAuth('DELETE', `/projects/${slug}`);
    } catch {
      /* already gone */
    }
  }
});

async function createTestProject(prefix: string): Promise<string> {
  const slug = uniqueId(prefix);
  const created = await api('POST', '/projects', { name: prefix.toUpperCase(), slug });
  assert.strictEqual(created.status, 201, `create ${slug}: ${created.status}`);
  createdSlugs.push(slug);
  return slug;
}

test('fresh project: empty canvas with default shape and null updatedAt', async () => {
  const slug = await createTestProject('canvas-empty');
  const { status, json } = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(status, 200);
  assert.strictEqual(json.version, 1);
  assert.deepStrictEqual(json.nodes, []);
  assert.deepStrictEqual(json.edges, []);
  assert.strictEqual(json.updatedAt, null);
});

test('save canvas: valid document roundtrips, positions/colors/done preserved, updatedAt stamped', async () => {
  const slug = await createTestProject('canvas-roundtrip');
  const doc = canvasDoc(
    [
      node('note-1', 'Sticky note text', { fontSize: 20, textAlign: 'center' }),
      node('card-1', 'Task card', { type: 'card', done: true, color: 'blue', x: 400, y: 300, w: 280, h: 160, fontSize: 24, textAlign: 'right' }),
    ],
    [edge('e-1', 'note-1', 'card-1')]
  );
  const { status, json } = await api('PUT', `/projects/${slug}/canvas`, doc);
  assert.strictEqual(status, 200, `put: ${JSON.stringify(json)}`);
  assert.strictEqual(json.nodes.length, 2);
  assert.strictEqual(json.edges.length, 1);
  assert.ok(json.updatedAt, 'updatedAt stamped on save');

  const got = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(got.json.nodes.length, 2);
  assert.strictEqual(got.json.nodes[1].type, 'card');
  assert.strictEqual(got.json.nodes[1].done, true);
  assert.strictEqual(got.json.nodes[1].color, 'blue');
  assert.strictEqual(got.json.nodes[1].x, 400);
  assert.strictEqual(got.json.nodes[1].y, 300);
  assert.strictEqual(got.json.nodes[0].fontSize, 20);
  assert.strictEqual(got.json.nodes[0].textAlign, 'center');
  assert.strictEqual(got.json.nodes[1].fontSize, 24);
  assert.strictEqual(got.json.nodes[1].textAlign, 'right');
  assert.strictEqual(got.json.edges[0].from, 'note-1');
  assert.strictEqual(got.json.edges[0].to, 'card-1');
  assert.strictEqual(got.json.updatedAt, json.updatedAt);
});

test('canvas normalization: junk rows dropped, bad edges removed, numeric clamps applied', async () => {
  const slug = await createTestProject('canvas-normalize');
  const { status } = await api('PUT', `/projects/${slug}/canvas`, {
    version: 1,
    nodes: [
      node('note-1', 'kept'),
      { id: '', text: '', x: 'inf', y: null, w: 3, h: 99999, color: 'purple', type: null },
      42,
      null,
      { id: 'note-2', text: 'ok', x: 0, y: 0, w: 50, h: 30, color: 'green', type: 'card', done: true, fontSize: 99, textAlign: 'diagonal' },
    ],
    edges: [
      edge('e-1', 'note-1', 'note-2'),
      edge('e-bad', 'note-1', 'missing-node'),
      edge('e-self', 'x', 'x'),
      { id: 'e-garbage', from: 5, to: undefined },
    ],
  });
  assert.strictEqual(status, 200);
  const { json } = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(json.nodes.length, 3, 'junk object is kept as an empty note (regenerated id)');
  const ids = json.nodes.map((n: any) => n.id);
  assert.ok(ids.includes('note-1') && ids.includes('note-2'), 'valid nodes preserved');
  assert.deepStrictEqual(json.edges.map((e: any) => e.id), ['e-1']);
  const n2 = json.nodes.find((n: any) => n.id === 'note-2');
  assert.strictEqual(n2.w, 60, 'tiny width floored');
  assert.strictEqual(n2.h, 40, 'small height floored');
  assert.strictEqual(n2.color, 'green');
  assert.strictEqual(n2.type, 'card');
  assert.strictEqual(n2.fontSize, 36, 'font size capped at the supported maximum');
  assert.strictEqual(n2.textAlign, undefined, 'invalid text alignment is omitted');
  const n1 = json.nodes.find((n: any) => n.id === 'note-1');
  assert.strictEqual(n1.x, 40, 'position preserved');
  const junk = json.nodes.find((n: any) => n.id !== 'note-1' && n.id !== 'note-2');
  assert.strictEqual(junk.text, '', 'junk text emptied but node kept');
  assert.strictEqual(junk.x, 0, 'non-numeric x defaults to 0');
  assert.strictEqual(junk.w, 60, 'tiny width floored');
  assert.strictEqual(junk.h, 900, 'huge height capped');
  assert.strictEqual(junk.color, 'yellow', 'unknown color normalizes');
  assert.strictEqual(junk.type, 'note', 'unknown type normalizes');
});

test('duplicate edges are deduped: one arrow per from→to direction', async () => {
  const slug = await createTestProject('canvas-dup-edge');
  const doc = canvasDoc(
    [node('a', 'A'), node('b', 'B')],
    [
      edge('e-1', 'a', 'b'),
      edge('e-2', 'a', 'b'), // exact duplicate pair — different id, same direction
      edge('e-3', 'b', 'a'), // reverse direction is still allowed
    ]
  );
  const { status, json } = await api('PUT', `/projects/${slug}/canvas`, doc);
  assert.strictEqual(status, 200, `put: ${JSON.stringify(json)}`);
  assert.strictEqual(json.edges.length, 2, 'duplicate a→b dropped, b→a kept');

  const got = await api('GET', `/projects/${slug}/canvas`);
  const pairs = got.json.edges.map((e: any) => `${e.from}>${e.to}`).sort();
  assert.deepStrictEqual(pairs, ['a>b', 'b>a']);
});

test('canvas rejected: missing arrays, oversized payload, non-object body all 400', async () => {
  const slug = await createTestProject('canvas-reject');
  const bad: unknown[] = [
    { nodes: 'x', edges: [] },
    { nodes: [], edges: {} },
    null,
    { nodes: new Array(201).fill(node('n', 'x')), edges: [] },
    { nodes: [], edges: new Array(401).fill(edge('e', 'a', 'b')) },
  ];
  for (const body of bad) {
    const { status } = await api('PUT', `/projects/${slug}/canvas`, body);
    assert.strictEqual(status, 400, `expected 400 for ${JSON.stringify(body)?.slice(0, 60)}`);
  }
});

test('canvas access control: member viewer read-only, editor writes, non-member viewer 403', async () => {
  const slug = await createTestProject('canvas-acl');

  // Members must be real users (the members route validates existence).
  const mkUser = async (name: string, role: string): Promise<{ id: string; username: string }> => {
    const create = await reqAuth('POST', '/users', { username: name, password: 'canvas-test-pw', role });
    assert.strictEqual(create.status, 201, `create user ${name}: ${create.status}`);
    const u = (await create.json()) as { id: string; username: string };
    return { id: u.id, username: u.username };
  };
  const viewer = await mkUser(uniqueId('canvas-viewer'), 'viewer');
  const editor = await mkUser(uniqueId('canvas-editor'), 'editor');
  const outsiderUser = await mkUser(uniqueId('canvas-outsider'), 'viewer');

  const tokenFor = (u: { id: string; username: string }, role: string) =>
    jwt.sign({ id: u.id, username: u.username, role, tv: 0 }, JWT_SECRET, { expiresIn: '24h' });

  const addMember = async (userId: string, role: string) => {
    const r = await reqAuth('POST', `/projects/${slug}/members`, { userId, role });
    assert.strictEqual(r.status, 200, `add member ${userId} (${role}): ${r.status}`);
  };
  await addMember(viewer.id, 'viewer');
  await addMember(editor.id, 'editor');

  // Outsider (real user, not a member): 403 even for read.
  const outsiderRes = await req('GET', `/projects/${slug}/canvas`, undefined, {
    Authorization: `Bearer ${tokenFor(outsiderUser, 'viewer')}`,
  });
  assert.strictEqual(outsiderRes.status, 403, 'outsider cannot even read');

  // Member viewer: read 200, write 403, write never persisted.
  const viewerGet = await req('GET', `/projects/${slug}/canvas`, undefined, {
    Authorization: `Bearer ${tokenFor(viewer, 'viewer')}`,
  });
  assert.strictEqual(viewerGet.status, 200, 'member viewer can read');
  const viewerPut = await req('PUT', `/projects/${slug}/canvas`, canvasDoc([node('n', 'should not save')]), {
    Authorization: `Bearer ${tokenFor(viewer, 'viewer')}`,
  });
  assert.strictEqual(viewerPut.status, 403, 'member viewer cannot write');
  const afterViewerPut = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(afterViewerPut.json.nodes.length, 0, 'viewer write never persisted');

  // Member editor: can write.
  const editorPut = await req('PUT', `/projects/${slug}/canvas`, canvasDoc([node('note-1', 'by editor')]), {
    Authorization: `Bearer ${tokenFor(editor, 'editor')}`,
  });
  assert.strictEqual(editorPut.status, 200, 'member editor can write');
  const afterEditorPut = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(afterEditorPut.json.nodes.length, 1);
  assert.strictEqual(afterEditorPut.json.nodes[0].text, 'by editor');

  const opsBody = { ops: [{ op: 'node-patch', id: 'note-1', patch: { text: 'by-attacker' } }] };
  const anonOps = await req('POST', `/projects/${slug}/canvas/ops`, opsBody);
  assert.strictEqual(anonOps.status, 401, 'anonymous cannot push ops');
  const viewerOps = await req('POST', `/projects/${slug}/canvas/ops`, opsBody, {
    Authorization: `Bearer ${tokenFor(viewer, 'viewer')}`,
  });
  assert.strictEqual(viewerOps.status, 403, 'member viewer cannot push ops');
  const outsiderOps = await req('POST', `/projects/${slug}/canvas/ops`, opsBody, {
    Authorization: `Bearer ${tokenFor(outsiderUser, 'viewer')}`,
  });
  assert.strictEqual(outsiderOps.status, 403, 'outsider cannot push ops');
  const afterOps = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(afterOps.json.nodes[0].text, 'by editor', 'refused ops never persisted');

  // Cleanup temp users.
  const delUser = async (u: { id: string }) => {
    try {
      await reqAuth('DELETE', `/users/${u.id}`);
    } catch {
      /* ignore */
    }
  };
  await delUser(viewer);
  await delUser(editor);
  await delUser(outsiderUser);
});

test('canvasEditedAt is exposed on the project list after a save', async () => {
  const slug = await createTestProject('canvas-list');
  const initial = await reqAuth('GET', '/projects');
  const initialList = (await initial.json()).projects as any[];
  assert.strictEqual(initialList.find((x) => x.slug === slug)?.canvasEditedAt, null, 'prime cache with the empty canvas');

  const { status } = await api('PUT', `/projects/${slug}/canvas`, canvasDoc([node('n', 'recent')]));
  assert.strictEqual(status, 200);
  const res = await reqAuth('GET', '/projects');
  const list = (await res.json()).projects as any[];
  const p = list.find((x) => x.slug === slug);
  assert.ok(p, 'created project listed');
  assert.ok(p.canvasEditedAt, 'canvasEditedAt populated after a save');

  await new Promise((resolve) => setTimeout(resolve, 10));
  const ops = await api('POST', `/projects/${slug}/canvas/ops`, {
    ops: [{ op: 'node-add', node: node('n2', 'live update') }],
  });
  assert.strictEqual(ops.status, 200);
  const afterOps = await reqAuth('GET', '/projects');
  const opsProject = ((await afterOps.json()).projects as any[]).find((x) => x.slug === slug);
  assert.strictEqual(opsProject?.canvasEditedAt, ops.json.updatedAt, 'ops writes invalidate the project-list cache');
});

test('canvas summary is injected into the AI chat context (server-side)', async () => {
  const slug = await createTestProject('canvas-context');
  const emptyCtx = await api('GET', `/chat/context?project=${slug}`);
  assert.strictEqual(emptyCtx.status, 200);
  assert.ok(
    !(emptyCtx.json.text || '').includes('[Planning canvas]'),
    'no canvas section injected while the canvas is empty'
  );

  await api('PUT', `/projects/${slug}/canvas`, canvasDoc([
    node('a', 'Ship auth'),
    node('b', 'Review the login flow', { type: 'card', done: true, color: 'green', w: 260, h: 120 }),
    node('c', '', { type: 'card' }),
  ]));

  const ctx = await api('GET', `/chat/context?project=${slug}`);
  assert.strictEqual(ctx.status, 200);
  assert.match(ctx.json.text, /\[Planning canvas\]/);
  assert.match(ctx.json.text, /- \[note\] Ship auth/);
  assert.match(ctx.json.text, /- \[done\] Review the login flow/);
  assert.match(ctx.json.text, /1 completed card\(s\)/);
  assert.ok(!/\[note\]\s*$/.test(ctx.json.text.split('\n').find((l: string) => l.startsWith('- [note]')) || ''), 'empty placeholder omitted');
});

test('all-brief reports the canvas board size once a board exists', async () => {
  const slug = await createTestProject('canvas-allbrief');
  const before = await api('GET', '/chat/context?project=all');
  assert.strictEqual(before.status, 200);
  const freshLine = (before.json.text as string).split('\n').find((l) => l.includes(`[${slug}]`)) || '';
  assert.ok(!freshLine.includes('board:'), 'fresh project has no board marker');

  await api('PUT', `/projects/${slug}/canvas`, canvasDoc([node('a', 'One idea'), node('b', 'Two ideas')]));

  const after = await api('GET', '/chat/context?project=all');
  assert.strictEqual(after.status, 200);
  const line = (after.json.text as string).split('\n').find((l) => l.includes(`[${slug}]`)) || '';
  assert.match(line, /board: 2 nodes/);
});

test('saving a board mirrors a flat WSD_CANVAS.md into the workspace (removed when it empties)', async () => {
  const slug = await createTestProject('canvas-mirror');

  const empty = await api('GET', `/projects/${slug}/file?path=WSD_CANVAS.md`);
  assert.strictEqual(empty.status, 404, 'no mirror before the board has content');

  await api('PUT', `/projects/${slug}/canvas`, canvasDoc([
    node('m1', 'Mirror this idea'),
    node('m2', 'And this card', { type: 'card' }),
  ]));

  const mirror = await api('GET', `/projects/${slug}/file?path=WSD_CANVAS.md`);
  assert.strictEqual(mirror.status, 200, 'mirror written after board save');
  assert.match(mirror.json.content, /WSD Project Canvas/);
  assert.match(mirror.json.content, /- \[note\] Mirror this idea/);
  assert.match(mirror.json.content, /- \[task\] And this card/);

  await api('PUT', `/projects/${slug}/canvas`, canvasDoc([]));
  const gone = await api('GET', `/projects/${slug}/file?path=WSD_CANVAS.md`);
  assert.strictEqual(gone.status, 404, 'empty board removes the stale mirror');
});

test('swimlane sections: persist, normalize dangling refs, and tag the canvas mirror', async () => {
  const slug = await createTestProject('canvas-sections');

  const doc = {
    version: 1,
    nodes: [
      node('s1', 'Planned in backend', { section: 'sec-backend' }),
      node('s2', 'Planned in frontend', { section: 'sec-frontend' }),
      node('s3', 'Unassigned'),
    ],
    edges: [],
    sections: [
      { id: 'sec-backend', name: 'Backend', color: 'blue' },
      { id: 'sec-frontend', name: 'Frontend', color: 'green' },
    ],
    updatedAt: null,
  };

  const put = await api('PUT', `/projects/${slug}/canvas`, doc);
  assert.strictEqual(put.status, 200, `save sections failed: ${put.status}`);
  assert.strictEqual(put.json.sections.length, 2, 'sections persisted');
  assert.strictEqual(put.json.nodes[0].section, 'sec-backend');

  const get = await api('GET', `/projects/${slug}/canvas`);
  assert.strictEqual(get.status, 200);
  assert.strictEqual(get.json.sections.length, 2);

  // Dangling section refs are dropped on the way back.
  const dirty = {
    version: 1,
    nodes: [
      node('d1', 'Ref dangling', { section: 'ghost' }),
      node('d2', 'Fine'),
    ],
    edges: [],
    sections: [],
    updatedAt: null,
  };
  const dirtyPut = await api('PUT', `/projects/${slug}/canvas`, dirty);
  assert.strictEqual(dirtyPut.status, 200);
  assert.strictEqual(dirtyPut.json.nodes[0].section, undefined, 'dangling section ref removed');

  // Re-add a real section + assignment, then verify the mirror tags the line.
  await api('PUT', `/projects/${slug}/canvas`, {
    version: 1,
    nodes: [
      node('r1', 'Planned in infra', { section: 'sec-0' }),
    ],
    edges: [],
    sections: [{ id: 'sec-0', name: 'Infra', color: 'blue' }],
    updatedAt: null,
  });
  const mirror = await api('GET', `/projects/${slug}/file?path=WSD_CANVAS.md`);
  assert.strictEqual(mirror.status, 200, 'mirror exists with a sectioned board');
  assert.match(mirror.json.content, /- \[note\] \[Infra\] Planned in infra/);
});

test('canvas live sync: a PUT broadcasts a canvas-updated nudge to the project room', async () => {
  const slug = await createTestProject('canvas-live');
  const token = signTestToken();
  const wsBase = API_URL.replace(/\/api$/, '').replace(/^http/, 'ws');
  const ws = new WebSocket(`${wsBase}/ws/projects/${encodeURIComponent(slug)}/canvas?token=${encodeURIComponent(token)}`);

  try {
    // The room must accept an authenticated member connection.
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws open timeout')), 8000);
      ws.once('open', () => { clearTimeout(t); resolve(); });
      ws.once('error', (e) => { clearTimeout(t); reject(e); });
    });

    // Register the listener BEFORE the save so nothing is missed.
    const nudgePromise = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no canvas-updated nudge within 8s')), 8000);
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg?.type === 'canvas-updated') { clearTimeout(t); resolve(msg); }
        } catch { /* ignore */ }
      });
    });
    // If the test bails before the nudge arrives, don't let the late timer
    // rejection crash the run (node:test treats unhandled rejections as errors).
    nudgePromise.catch(() => {});

    const put = await api('PUT', `/projects/${slug}/canvas`, {
      version: 1,
      nodes: [node('live-1', 'Synced live')],
      edges: [],
      updatedAt: null,
    });
    assert.strictEqual(put.status, 200, `save failed: ${put.status}`);

    const nudge = await nudgePromise;
    assert.strictEqual(nudge.type, 'canvas-updated');
    assert.strictEqual(nudge.nodes, 1, 'nudge carries the new node count');
    assert.strictEqual(nudge.edges, 0);
    assert.ok(typeof nudge.updatedAt === 'string' && nudge.updatedAt.length > 0, 'nudge carries updatedAt');
  } finally {
    try { ws.close(); } catch { /* already gone */ }
  }
});

test('canvas ops: differential batch applies, broadcasts, is idempotent and caps batch size', async () => {
  const slug = await createTestProject('canvas-ops');
  const token = signTestToken();
  const wsBase = API_URL.replace(/\/api$/, '').replace(/^http/, 'ws');
  const ws = new WebSocket(`${wsBase}/ws/projects/${encodeURIComponent(slug)}/canvas?token=${encodeURIComponent(token)}`);

  const collected: any[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws open timeout')), 8000);
      ws.once('open', () => { clearTimeout(t); resolve(); });
      ws.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === 'canvas-ops') collected.push(msg);
      } catch { /* ignore */ }
    });

    // 1) add + patch + edge in one batch. The edge label has padding and a
    // control char so the broadcast proves normalization, not verbatim echo.
    const batch1 = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-add', node: node('op-a', 'Alpha') },
        { op: 'node-add', node: node('op-b', 'Beta') },
        { op: 'node-patch', id: 'op-a', patch: { x: 123, y: 45, fontSize: 20, textAlign: 'center' } },
        { op: 'edge-add', edge: { id: 'op-e1', from: 'op-a', to: 'op-b', label: '  arrow\u0007  ' } },
      ],
    });
    assert.strictEqual(batch1.status, 200, `ops batch 1 failed: ${batch1.status} ${JSON.stringify(batch1.json)}`);

    let doc = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(doc.nodes.length, 2, 'both nodes added');
    const a = doc.nodes.find((n: CanvasNode) => n.id === 'op-a');
    assert.strictEqual(a.x, 123, 'patch applied');
    assert.strictEqual(a.fontSize, 20, 'font size patch applied');
    assert.strictEqual(a.textAlign, 'center', 'text alignment patch applied');
    assert.strictEqual(doc.edges.length, 1, 'edge added');
    assert.strictEqual(doc.edges[0].label, 'arrow', 'edge label normalized on the stored board');

    // 2) idempotent resend: same node-add + unknown-id patch + unknown kind
    const batch2 = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-add', node: node('op-a', 'Alpha-resend') },
        { op: 'node-patch', id: 'ghost', patch: { text: 'x' } },
      ],
    });
    assert.strictEqual(batch2.status, 200, 'resend batch must be a 200 no-op');
    doc = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(doc.nodes.length, 2, 'node-add resend did not duplicate');
    assert.strictEqual(doc.nodes.find((n: CanvasNode) => n.id === 'op-a').text, 'Alpha', 'resend did not overwrite');

    // 3) cascade: deleting a node kills its edges
    const batch3 = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'node-del', id: 'op-b' }],
    });
    assert.strictEqual(batch3.status, 200);
    doc = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(doc.nodes.length, 1);
    assert.strictEqual(doc.edges.length, 0, 'edge cascaded away with its node');

    // 4) validation: empty batch, unknown op kind, over-cap batch
    const empty = await api('POST', `/projects/${slug}/canvas/ops`, { ops: [] });
    assert.strictEqual(empty.status, 400, 'empty batch rejected');
    const unknown = await api('POST', `/projects/${slug}/canvas/ops`, { ops: [{ op: 'board-wipe' }] });
    assert.strictEqual(unknown.status, 400, 'unknown op kind rejected');
    const tooMany = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: Array.from({ length: 41 }, (_, i) => ({ op: 'node-patch', id: 'op-a', patch: { x: i } })),
    });
    assert.strictEqual(tooMany.status, 400, 'over-cap batch rejected');

    // 5) the room receives what the server APPLIED, never the raw client ops.
    // Access control uses the same requireProjectAccess('editor') middleware
    // as PUT (covered by the canvas access test); here the subject is the
    // broadcast contract, including normalized payloads and skipped no-ops.
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(collected.length >= 3, `expected >=3 canvas-ops broadcasts, got ${collected.length}`);
    const first = collected[0];
    assert.strictEqual(first.type, 'canvas-ops');
    assert.deepStrictEqual(
      first.ops,
      [
        { op: 'node-add', node: { ...node('op-a', 'Alpha'), done: false } },
        { op: 'node-add', node: { ...node('op-b', 'Beta'), done: false } },
        { op: 'node-patch', id: 'op-a', patch: { x: 123, y: 45, fontSize: 20, textAlign: 'center' } },
        { op: 'edge-add', edge: { id: 'op-e1', from: 'op-a', to: 'op-b', label: 'arrow' } },
      ],
      'broadcast carries normalized applied ops, not the raw input batch'
    );
    assert.deepStrictEqual(collected[1].ops, [], 'idempotent resend broadcasts no applied ops');
    assert.deepStrictEqual(collected[2].ops, [{ op: 'node-del', id: 'op-b' }], 'delete broadcasts the applied op only');
    assert.ok(typeof first.by === 'string' && first.by.length > 0, 'broadcast carries the sender id');
  } finally {
    try { ws.close(); } catch { /* already gone */ }
  }
});

test('canvas ops: applyCanvasOps returns normalized applied ops without mutating caller input', () => {
  const slug = `canvas-pure-${uniqueId('ops')}`;
  const rawOps = [
    { op: 'node-add', node: node('pure-a', 'Pure') },
    { op: 'node-patch', id: 'pure-a', patch: { done: 1, color: 'pink', section: 'ghost', parent: null } },
  ];
  const before = structuredClone(rawOps);

  const result = applyCanvasOps(slug, rawOps);

  assert.deepStrictEqual(rawOps, before, 'the caller op array is never mutated');
  assert.deepStrictEqual(result.ops, [
    { op: 'node-add', node: { ...node('pure-a', 'Pure'), done: false } },
    { op: 'node-patch', id: 'pure-a', patch: { done: false, section: null, parent: null } },
  ], 'invalid color is dropped; done/section/parent are normalized in the applied op');
  assert.deepStrictEqual(result.canvas.nodes, [{ ...node('pure-a', 'Pure'), done: false }]);
});

test('canvas ops: frame deletion broadcasts generated reparenting ops', async () => {
  const slug = await createTestProject('canvas-reparent');
  const token = signTestToken();
  const wsBase = API_URL.replace(/\/api$/, '').replace(/^http/, 'ws');
  const ws = new WebSocket(`${wsBase}/ws/projects/${encodeURIComponent(slug)}/canvas?token=${encodeURIComponent(token)}`);
  const collected: any[] = [];

  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws open timeout')), 8000);
      ws.once('open', () => { clearTimeout(t); resolve(); });
      ws.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === 'canvas-ops') collected.push(msg);
      } catch { /* ignore */ }
    });

    const saved = await api('PUT', `/projects/${slug}/canvas`, canvasDoc([
      frameNode('frame-1', 'Frame'),
      node('child-1', 'Child', { parent: 'frame-1' }),
    ]));
    assert.strictEqual(saved.status, 200, `seed frame failed: ${JSON.stringify(saved.json)}`);

    const deleted = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'node-del', id: 'frame-1' }],
    });
    assert.strictEqual(deleted.status, 200, `frame deletion failed: ${JSON.stringify(deleted.json)}`);

    await new Promise((r) => setTimeout(r, 600));
    assert.ok(collected.length >= 1, 'frame deletion was broadcast');
    assert.deepStrictEqual(collected[0].ops, [
      { op: 'node-del', id: 'frame-1' },
      { op: 'node-patch', id: 'child-1', patch: { parent: null } },
    ], 'the generated reparenting op follows the delete in the broadcast');

    const doc = (await api('GET', `/projects/${slug}/canvas`)).json;
    const child = doc.nodes.find((n: CanvasNode) => n.id === 'child-1');
    assert.strictEqual(child.parent, undefined, 'stored child is detached from the deleted frame');
    assert.strictEqual(child.x, 40, 'reparenting does not move the child');
    assert.strictEqual(child.y, 80, 'reparenting does not move the child vertically');
  } finally {
    try { ws.close(); } catch { /* already gone */ }
  }
});

test('canvas ops: node-z and edge-patch broadcasts carry normalized applied ops', async () => {
  const slug = await createTestProject('canvas-z-label');
  const token = signTestToken();
  const wsBase = API_URL.replace(/\/api$/, '').replace(/^http/, 'ws');
  const ws = new WebSocket(`${wsBase}/ws/projects/${encodeURIComponent(slug)}/canvas?token=${encodeURIComponent(token)}`);
  const collected: any[] = [];

  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws open timeout')), 8000);
      ws.once('open', () => { clearTimeout(t); resolve(); });
      ws.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === 'canvas-ops') collected.push(msg);
      } catch { /* ignore */ }
    });

    const saved = await api('PUT', `/projects/${slug}/canvas`, canvasDoc(
      [node('z-a', 'A'), node('z-b', 'B')],
      [edge('e-1', 'z-a', 'z-b')]
    ));
    assert.strictEqual(saved.status, 200, `seed board failed: ${JSON.stringify(saved.json)}`);

    const changed = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-z', id: 'z-a', to: 'front' },
        { op: 'edge-patch', id: 'e-1', label: '  next\u0007  ' },
      ],
    });
    assert.strictEqual(changed.status, 200, `z/label batch failed: ${JSON.stringify(changed.json)}`);

    await new Promise((r) => setTimeout(r, 600));
    assert.ok(collected.length >= 1, 'z/label batch was broadcast');
    assert.deepStrictEqual(collected[0].ops, [
      { op: 'node-z', id: 'z-a', to: 'front' },
      { op: 'edge-patch', id: 'e-1', label: 'next' },
    ], 'broadcast carries normalized z and label ops');

    const doc = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(doc.edges[0].label, 'next', 'stored edge label is normalized');
    assert.strictEqual(doc.nodes[doc.nodes.length - 1].id, 'z-a', 'node moved to front');
  } finally {
    try { ws.close(); } catch { /* already gone */ }
  }
});

test('canvas presence: roster broadcast + cursor relay between two clients', async () => {
  const slug = await createTestProject('canvas-presence');
  const wsBase = API_URL.replace(/\/api$/, '').replace(/^http/, 'ws');

  // A second real member so cursors flow across (different) user ids.
  const peerName = uniqueId('canvas-peer');
  const mk = await reqAuth('POST', '/users', { username: peerName, password: 'canvas-test-pw', role: 'viewer' });
  assert.strictEqual(mk.status, 201, `create peer user: ${mk.status}`);
  const peer = (await mk.json()) as { id: string; username: string };
  const peerToken = jwt.sign({ id: peer.id, username: peer.username, role: 'viewer', tv: 0 }, JWT_SECRET, { expiresIn: '24h' });
  const addM = await reqAuth('POST', `/projects/${slug}/members`, { userId: peer.id, role: 'viewer' });
  assert.strictEqual(addM.status, 200, 'add peer member');

  const open = (token: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const s = new WebSocket(`${wsBase}/ws/projects/${encodeURIComponent(slug)}/canvas?token=${encodeURIComponent(token)}`);
      s.on('open', () => resolve(s));
      s.on('error', reject);
    });

  let wsA: WebSocket | null = null;
  let wsB: WebSocket | null = null;
  try {
    // Each client eventually sees a roster containing BOTH users.
    const rosterWithBoth = (ws: WebSocket) =>
      new Promise<any>((resolve, reject) => {
        const to = setTimeout(() => reject(new Error('roster timeout')), 5000);
        const onMsg = (raw: any) => {
          try {
            const m = JSON.parse(raw.toString());
            if (m?.type === 'canvas-roster' && Array.isArray(m.users) && m.users.some((u: any) => u.id === peer.id)) {
              clearTimeout(to);
              ws.off('message', onMsg);
              resolve(m);
            }
          } catch { /* keep waiting */ }
        };
        ws.on('message', onMsg);
      });

    // Attach each listener IMMEDIATELY after its own socket opens — before the
    // peer even connects. The server broadcasts the roster once per join and
    // never rebroadcasts, so listeners attached only after BOTH sockets were
    // open could miss both frames (the join-time roster arrives in the window
    // between the second 'open' and the attach) and flake on timing.
    wsA = await open(signTestToken());
    const raPending = rosterWithBoth(wsA);
    wsB = await open(peerToken);
    const rbPending = rosterWithBoth(wsB);
    const ra = await raPending;
    await rbPending;
    const adminId = ra.users.find((u: any) => u.id !== peer.id)?.id;
    assert.ok(adminId, 'roster includes the initiating user too');
    assert.ok(ra.users.every((u: any) => typeof u.username === 'string'), 'roster carries usernames');

    // Cursor relay: A moves → B receives the frame attributed to A...
    const cursorAtB = new Promise<any>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('cursor relay timeout')), 5000);
      wsB!.once('message', (raw: any) => { clearTimeout(to); resolve(JSON.parse(raw.toString())); });
    });
    wsA!.send(JSON.stringify({ type: 'cursor', x: 111.5, y: -40 }));
    const cur = await cursorAtB;
    assert.strictEqual(cur.type, 'cursor');
    assert.strictEqual(cur.by, adminId, 'cursor frame carries the mover id');
    assert.strictEqual(cur.x, 111.5);
    assert.strictEqual(cur.y, -40);

    // ...and A never hears its own cursor back (any A-attributed frame at A
    // is a server bug — B's relayed frames are legitimate).
    let selfEcho = false;
    const echoTrap = (raw: any) => {
      try { if (JSON.parse(raw.toString())?.by === adminId) selfEcho = true; } catch { /* junk */ }
    };
    wsA!.on('message', echoTrap);

    // Junk frames must not kill the room: garbage then a valid B→A cursor.
    wsB!.send('not-json{{');
    wsB!.send(JSON.stringify({ type: 'cursor', x: 5, y: 6 }));
    const cur2 = await new Promise<any>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('cursor relay timeout (B→A)')), 5000);
      wsA!.once('message', (raw: any) => { wsA!.off('message', echoTrap); clearTimeout(to); resolve(JSON.parse(raw.toString())); });
    });
    assert.strictEqual(cur2.type, 'cursor', 'room survives malformed frames');
    assert.strictEqual(cur2.by, peer.id, 'B→A relay carries B id');
    assert.strictEqual(selfEcho, false, 'sender excluded from its own cursor broadcast');
  } finally {
    for (const s of [wsA, wsB]) { try { s?.close(); } catch { /* already gone */ } }
    try { await reqAuth('DELETE', `/users/${peer.id}`); } catch { /* cleanup best-effort */ }
  }
});

  test('shape/frame board: roundtrip shapes, nesting, parent patches and edge labels', async () => {
    const slug = await createTestProject('cv-shapes');
    const doc = {
      version: 1,
      nodes: [
        frameNode('f-outer', 'Outer', { x: 0, y: 0, w: 900, h: 700 }),
        frameNode('f-inner', 'Inner', { x: 100, y: 100, w: 400, h: 300, parent: 'f-outer' }),
        shapeNode('s-circle', 'Review', 'database', { x: 150, y: 150, w: 100, h: 80, parent: 'f-inner', color: 'red' }),
        node('n-root', 'Root note', { parent: 'f-inner', done: false }),
      ],
      edges: [edge('e-label', 'n-root', 's-circle', 'flows to deploy')],
      sections: [],
      updatedAt: null,
    };
    const saved = await api('PUT', `/projects/${slug}/canvas`, doc);
    assert.strictEqual(saved.status, 200, `put: ${JSON.stringify(saved.json)}`);
    assert.deepStrictEqual(saved.json.nodes, doc.nodes);
    assert.deepStrictEqual(saved.json.edges, doc.edges);

    const patched = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-patch', id: 'n-root', patch: { parent: null, x: 200, y: 200 } },
        { op: 'edge-patch', id: 'e-label', label: ' relabeled  ' },
      ],
    });
    assert.strictEqual(patched.status, 200, `ops: ${JSON.stringify(patched.json)}`);
    const after = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(after.nodes.find((n: CanvasNode) => n.id === 'n-root')?.parent, undefined);
    assert.strictEqual(after.nodes.find((n: CanvasNode) => n.id === 'n-root')?.x, 200);
    assert.strictEqual(after.edges[0]?.label, 'relabeled');

    const cleared = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-patch', id: 's-circle', patch: { parent: null } },
        { op: 'edge-patch', id: 'e-label', label: null },
      ],
    });
    assert.strictEqual(cleared.status, 200, `ops clear: ${JSON.stringify(cleared.json)}`);
    const finalDoc = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(finalDoc.nodes.find((n: CanvasNode) => n.id === 's-circle')?.parent, undefined);
    assert.strictEqual(finalDoc.edges[0]?.label, undefined);
  });

  test('shape/frame writes reject invalid shape, parent, cycle, depth, containment and frame cap', async () => {
    const slug = await createTestProject('cv-shape-bad');

    // Classic shapes (triangle/ellipse/diamond) are no longer accepted in strict saves;
    // a bogus kind is still rejected with the same contract error.
    const badShape = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [shapeNode('s1', 'x', 'hexagon' as unknown as CanvasShapeKind, { x: 0, y: 0, w: 60, h: 60 })],
      edges: [],
    });
    assert.strictEqual(badShape.status, 400);
    assert.match(String(badShape.json.error), /shape nodes require shape/);

    const missingParent = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [node('n1', 'x', { parent: 'missing' })],
      edges: [],
    });
    assert.strictEqual(missingParent.status, 400);
    assert.strictEqual(missingParent.json.error, 'Invalid canvas parent graph');

    const noteParent = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [node('n1', 'anchor'), node('n2', 'child', { x: 5, y: 5, parent: 'n1' })],
      edges: [],
    });
    assert.strictEqual(noteParent.status, 400);
    assert.strictEqual(noteParent.json.error, 'Invalid canvas parent graph');

    const cyclicBase = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [
        frameNode('f1', 'F1', { x: 0, y: 0, w: 900, h: 900 }),
        frameNode('f2', 'F2', { x: 10, y: 10, w: 400, h: 400, parent: 'f1' }),
        frameNode('f3', 'F3', { x: 0, y: 0, w: 500, h: 500, parent: 'f2' }),
      ],
      edges: [],
    });
    assert.strictEqual(cyclicBase.status, 200, `cyclic base: ${JSON.stringify(cyclicBase.json)}`);
    const cyclicPatch = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'node-patch', id: 'f1', patch: { parent: 'f3' } }],
    });
    assert.strictEqual(cyclicPatch.status, 400);
    assert.strictEqual(cyclicPatch.json.error, 'Invalid canvas parent graph');

    const tooDeep = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [
        frameNode('d1', 'D1', { x: 0, y: 0, w: 1000, h: 1000 }),
        frameNode('d2', 'D2', { x: 10, y: 10, w: 900, h: 900, parent: 'd1' }),
        frameNode('d3', 'D3', { x: 20, y: 20, w: 800, h: 800, parent: 'd2' }),
        frameNode('d4', 'D4', { x: 30, y: 30, w: 700, h: 700, parent: 'd3' }),
        frameNode('d5', 'D5', { x: 40, y: 40, w: 600, h: 600, parent: 'd4' }),
        node('n-deep', 'deep', { x: 50, y: 50, parent: 'd5' }),
      ],
      edges: [],
    });
    assert.strictEqual(tooDeep.status, 400);
    assert.strictEqual(tooDeep.json.error, 'Invalid canvas parent graph');

    const outside = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [
        frameNode('f-out', 'Out', { x: 0, y: 0, w: 100, h: 100 }),
        node('n-out', 'outside', { x: 500, y: 500, parent: 'f-out' }),
      ],
      edges: [],
    });
    assert.strictEqual(outside.status, 400);
    assert.strictEqual(outside.json.error, 'Invalid canvas parent graph');

    const frames = Array.from({ length: MAX_FRAMES }, (_, i) =>
      frameNode(`cf-${i}`, `F${i}`, { x: i * 5, y: i * 5, w: 30, h: 30 })
    );
    const atCap = await api('PUT', `/projects/${slug}/canvas`, { nodes: frames, edges: [] });
    assert.strictEqual(atCap.status, 200, `at cap: ${JSON.stringify(atCap.json)}`);
    const overCap = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [...frames, frameNode('cf-extra', 'Extra', { x: 500, y: 500, w: 20, h: 20 })],
      edges: [],
    });
    assert.strictEqual(overCap.status, 400);
    assert.strictEqual(overCap.json.error, `Too many canvas frames (max ${MAX_FRAMES})`);
  });

  test('frame moves are atomic and deleting a frame reparents children without moving them', async () => {
    const slug = await createTestProject('cv-frame-move');
    const doc = {
      version: 1,
      nodes: [
        frameNode('g1', 'Grand', { x: 0, y: 0, w: 900, h: 900 }),
        frameNode('f1', 'Frame', { x: 100, y: 100, w: 400, h: 300, parent: 'g1' }),
        shapeNode('s1', 'Shape', 'rect', { x: 150, y: 150, w: 100, h: 80, parent: 'f1' }),
        node('n1', 'Inside', { x: 120, y: 120, parent: 'f1' }),
        node('n2', 'Outside', { x: 700, y: 700 }),
      ],
      edges: [],
    };
    const saved = await api('PUT', `/projects/${slug}/canvas`, doc);
    assert.strictEqual(saved.status, 200, `save: ${JSON.stringify(saved.json)}`);

    const moved = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-patch', id: 'f1', patch: { x: 500, y: 500 } },
        { op: 'node-patch', id: 's1', patch: { x: 550, y: 550 } },
        { op: 'node-patch', id: 'n1', patch: { x: 520, y: 520 } },
      ],
    });
    assert.strictEqual(moved.status, 200, `move: ${JSON.stringify(moved.json)}`);
    const afterMove = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(afterMove.nodes.find((n: CanvasNode) => n.id === 'f1')?.x, 500);
    assert.strictEqual(afterMove.nodes.find((n: CanvasNode) => n.id === 's1')?.x, 550);
    assert.strictEqual(afterMove.nodes.find((n: CanvasNode) => n.id === 'n1')?.y, 520);

    const failed = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-patch', id: 'f1', patch: { x: 100, y: 100 } },
        { op: 'node-patch', id: 's1', patch: { x: 550, y: 550 } },
      ],
    });
    assert.strictEqual(failed.status, 400);
    const unchanged = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(unchanged.nodes.find((n: CanvasNode) => n.id === 'f1')?.x, 500);
    assert.strictEqual(unchanged.nodes.find((n: CanvasNode) => n.id === 's1')?.x, 550);

    const deleted = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'node-del', id: 'f1' }],
    });
    assert.strictEqual(deleted.status, 200, `delete: ${JSON.stringify(deleted.json)}`);
    const reparented = (await api('GET', `/projects/${slug}/canvas`)).json;
    const shape = reparented.nodes.find((n: CanvasNode) => n.id === 's1');
    const inside = reparented.nodes.find((n: CanvasNode) => n.id === 'n1');
    assert.strictEqual(shape?.parent, 'g1');
    assert.strictEqual(inside?.parent, 'g1');
    assert.strictEqual(shape?.x, 550);
    assert.strictEqual(inside?.y, 520);
  });

  test('edge labels validate and trim; node-z reorders front and back', async () => {
    const slug = await createTestProject('cv-edge-label');
    const saved = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [node('z1', 'one'), node('z2', 'two'), node('z3', 'three')],
      edges: [edge('ze1', 'z1', 'z2')],
    });
    assert.strictEqual(saved.status, 200, `save: ${JSON.stringify(saved.json)}`);

    const tooLong = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'edge-patch', id: 'ze1', label: 'x'.repeat(EDGE_LABEL_MAX + 1) }],
    });
    assert.strictEqual(tooLong.status, 400);
    assert.strictEqual(tooLong.json.error, `Edge label too long (max ${EDGE_LABEL_MAX})`);

    const badType = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'edge-patch', id: 'ze1', label: 7 }],
    });
    assert.strictEqual(badType.status, 400);
    assert.strictEqual(badType.json.error, 'edge label must be a string or null');

    const patched = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'edge-patch', id: 'ze1', label: 'one\n two ' },
        { op: 'node-z', id: 'z1', to: 'front' },
        { op: 'node-z', id: 'z2', to: 'back' },
      ],
    });
    assert.strictEqual(patched.status, 200, `patch: ${JSON.stringify(patched.json)}`);
    const after = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(after.edges[0]?.label, 'one two');
    assert.deepStrictEqual(after.nodes.map((n: CanvasNode) => n.id), ['z2', 'z3', 'z1']);

    const badZ = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'node-z', id: 'z1', to: 'middle' }],
    });
    assert.strictEqual(badZ.status, 400);
    assert.strictEqual(badZ.json.error, 'node-z: to must be front or back');
    const unknownZ = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [{ op: 'node-z', id: 'missing', to: 'front' }],
    });
    assert.strictEqual(unknownZ.status, 200, 'unknown id is an idempotent no-op');
  });

  test('shapes, frames and parent markers render in the mirror and AI context', async () => {
    const slug = await createTestProject('cv-shape-context');
    const saved = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [
        frameNode('mf', 'Sprint 4', { x: 0, y: 0, w: 800, h: 600 }),
        shapeNode('ms', 'Blocked on API', 'database', { x: 100, y: 100, w: 100, h: 80, parent: 'mf' }),
        node('mn', 'Legacy note'),
        node('mc', 'Legacy card', { type: 'card', done: true }),
      ],
      edges: [],
    });
    assert.strictEqual(saved.status, 200, `save: ${JSON.stringify(saved.json)}`);

    const mirror = await api('GET', `/projects/${slug}/file?path=WSD_CANVAS.md`);
    assert.strictEqual(mirror.status, 200, `mirror: ${JSON.stringify(mirror.json)}`);
    assert.match(mirror.json.content, /^- \[frame: Sprint 4\]$/m);
    assert.match(mirror.json.content, /^- \[shape:database\] Blocked on API in Sprint 4$/m);
    assert.match(mirror.json.content, /^- \[note\] Legacy note$/m);
    assert.match(mirror.json.content, /^- \[done\] Legacy card$/m);

    const ctx = await api('GET', `/chat/context?project=${slug}`);
    assert.strictEqual(ctx.status, 200, `context: ${JSON.stringify(ctx.json)}`);
    assert.match(ctx.json.text, /- \[frame: Sprint 4\]/);
    assert.match(ctx.json.text, /- \[shape:database\] Blocked on API in Sprint 4/);
    assert.match(ctx.json.text, /- \[note\] Legacy note/);
    assert.match(ctx.json.text, /- \[done\] Legacy card/);

    const cappedSlug = await createTestProject('cv-shape-cap');
    const longText = 'X'.repeat(MAX_TEXT);
    const cappedSave = await api('PUT', `/projects/${cappedSlug}/canvas`, {
      nodes: [shapeNode('ms-long', longText, 'rect', { x: 0, y: 0, w: 60, h: 40 })],
      edges: [],
    });
    assert.strictEqual(cappedSave.status, 200, `long save: ${JSON.stringify(cappedSave.json)}`);
    const formatted = formatCanvasForContext(cappedSlug);
    assert.ok(formatted.startsWith('[Planning canvas]'));
    assert.ok(formatted.length <= 1501, `context cap: ${formatted.length}`);
  });

  test('Miro extension round-trip: text/image/cloud-shape/frame nodes preserve their fields', async () => {
    const slug = await createTestProject('cv-miro-roundtrip');
    const imgSrc = pngSrc('roundtrip-image-bytes');
    const doc = {
      version: 1,
      nodes: [
        textNode('mx-text', 'Standalone heading', { x: 40, y: 40, fontSize: 20, textAlign: 'center', section: 'sec-mx' }),
        shapeNode('mx-cloud', 'Careful', 'cloud', { x: 340, y: 40, w: 160, h: 120, color: 'red' }),
        frameNode('mx-frame', 'Sprint Frame', { x: 0, y: 200, w: 800, h: 400, color: 'green' }),
        imageNode('mx-img', imgSrc, { alt: 'Launch chart', x: 100, y: 260, parent: 'mx-frame' }),
        textNode('mx-text-in', 'Inside the frame', { x: 400, y: 280, parent: 'mx-frame' }),
      ],
      edges: [edge('mx-e1', 'mx-text', 'mx-cloud'), edge('mx-e2', 'mx-img', 'mx-text-in')],
      sections: [{ id: 'sec-mx', name: 'Miro', color: 'blue' }],
      updatedAt: null,
    };
    const saved = await api('PUT', `/projects/${slug}/canvas`, doc);
    assert.strictEqual(saved.status, 200, `put: ${JSON.stringify(saved.json)}`);

    // Reload persistence: a GET returns the same normalized board.
    const got = (await api('GET', `/projects/${slug}/canvas`)).json;
    const byId = (id: string) => got.nodes.find((n: any) => n.id === id);
    assert.deepStrictEqual(byId('mx-text'), {
      id: 'mx-text', type: 'text', text: 'Standalone heading', x: 40, y: 40, w: 260, h: 64,
      color: 'blue', section: 'sec-mx', fontSize: 20, textAlign: 'center',
    });
    assert.strictEqual(byId('mx-cloud').type, 'shape');
    assert.strictEqual(byId('mx-cloud').shape, 'cloud');
    assert.strictEqual(byId('mx-cloud').color, 'red');
    assert.strictEqual(byId('mx-frame').type, 'frame');
    assert.strictEqual(byId('mx-frame').text, 'Sprint Frame');
    assert.deepStrictEqual(byId('mx-img'), {
      id: 'mx-img', type: 'image', src: imgSrc, alt: 'Launch chart', x: 100, y: 260, w: 240, h: 160, parent: 'mx-frame',
    });
    assert.strictEqual(byId('mx-text-in').parent, 'mx-frame');
    assert.strictEqual(got.edges.length, 2, 'edges touching text/image nodes survive');
    assert.strictEqual(got.sections[0].name, 'Miro');
    assert.strictEqual(got.updatedAt, saved.json.updatedAt, 'GET returns the saved stamp');
  });

  test('classic shape kind (triangle) is rejected in strict save and does not clobber the board', async () => {
    const slug = await createTestProject('cv-triangle');
    // Seed a valid board first so we can prove the rejected save doesn't clobber it.
    const seed = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [shapeNode('seed-1', 'Keep', 'database', { x: 0, y: 0, w: 160, h: 120 })],
      edges: [],
    });
    assert.strictEqual(seed.status, 200, `seed: ${JSON.stringify(seed.json)}`);

    const tri = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [shapeNode('tri-1', 'Pointy', 'triangle' as unknown as CanvasShapeKind, { x: 0, y: 0, w: 160, h: 120 })],
      edges: [],
    });
    assert.strictEqual(tri.status, 400, 'triangle rejected in strict save');
    assert.match(String(tri.json.error), /shape nodes require shape/);

    const bogus = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [shapeNode('hex-1', 'Nope', 'hexagon' as unknown as CanvasShapeKind, { x: 0, y: 0, w: 160, h: 120 })],
      edges: [],
    });
    assert.strictEqual(bogus.status, 400, 'bogus shape kind rejected');
    assert.match(String(bogus.json.error), /shape nodes require shape/);
    const got = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(got.nodes[0].id, 'seed-1', 'rejected save never clobbers the stored board');
    assert.strictEqual(got.nodes[0].shape, 'database');
  });

  test('image src matrix: png/jpeg/webp/gif data URLs accepted, svg/https/malformed/oversized rejected without clobbering', async () => {
    const slug = await createTestProject('cv-img-src');
    const validByMime: Record<string, string> = {
      png: pngSrc('matrix-image-bytes'),
      jpeg: jpegSrc('matrix-image-bytes'),
      webp: webpSrc('matrix-image-bytes'),
      gif: gifSrc('matrix-image-bytes'),
    };
    let lastValidSrc = '';
    for (const [mime, src] of Object.entries(validByMime)) {
      const put = await api('PUT', `/projects/${slug}/canvas`, { nodes: [imageNode('img-1', src)], edges: [] });
      assert.strictEqual(put.status, 200, `${mime} data URL accepted: ${JSON.stringify(put.json)}`);
      assert.strictEqual(put.json.nodes[0].src, src);
      lastValidSrc = src;
    }

    // Canonical short payloads (zero unused trailing bits) are no longer
    // sufficient on their own: the decoded bytes must also carry a valid
    // signature for the declared mime, so these short non-image payloads
    // are refused exactly like any other invalid src.
    const invalid: Array<[string, string]> = [
      ['canonical short payload AA==', 'data:image/png;base64,AA=='],
      ['canonical short payload AAA=', 'data:image/png;base64,AAA='],
      ['canonical short payload AAAA', 'data:image/png;base64,AAAA'],
      ['svg data URL', `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}`],
      ['remote https URL', 'https://example.com/diagram.png'],
      ['malformed base64', 'data:image/png;base64,!!!not-base64!!!'],
      ['empty payload', 'data:image/png;base64,'],
      ['non-canonical trailing bits AB==', 'data:image/png;base64,AB=='],
      ['non-canonical trailing bits AAB=', 'data:image/png;base64,AAB='],
      ['decoded over 1 MiB', dataUrl('png', Buffer.concat([PNG_SIG, Buffer.alloc(MAX_IMAGE_BYTES + 1 - PNG_SIG.length, 0x61)]))],
      ['data URL over char cap', `data:image/png;base64,${'A'.repeat(MAX_IMAGE_DATA_URL)}`],
    ];
    for (const [label, src] of invalid) {
      const put = await api('PUT', `/projects/${slug}/canvas`, { nodes: [imageNode('img-bad', src)], edges: [] });
      assert.strictEqual(put.status, 400, `${label} rejected`);
      assert.match(String(put.json.error), /image nodes require a valid image data URL/, `${label} error`);
      const got = (await api('GET', `/projects/${slug}/canvas`)).json;
      assert.strictEqual(got.nodes.length, 1, `${label}: stored board untouched`);
      assert.strictEqual(got.nodes[0].src, lastValidSrc, `${label}: previous image preserved`);
    }
  });

  test('image signature pins: mismatched mime/bytes, partial PNG and RIFF-only WebP rejected; GIF87a and GIF89a accepted', async () => {
    const slug = await createTestProject('cv-img-signatures');
    const seed = pngSrc('signature-seed');
    const seeded = await api('PUT', `/projects/${slug}/canvas`, { nodes: [imageNode('img-1', seed)], edges: [] });
    assert.strictEqual(seeded.status, 200, `seed: ${JSON.stringify(seeded.json)}`);

    const jpegBytesAsPng = dataUrl('png', Buffer.concat([JPEG_SIG, Buffer.from('jpeg-bytes')]));
    const pngBytesAsJpeg = dataUrl('jpeg', Buffer.concat([PNG_SIG, Buffer.from('png-bytes')]));
    const riffOnly11 = dataUrl('webp', Buffer.from('RIFF0000000', 'ascii'));
    const riffMissingWebp = dataUrl('webp', Buffer.from('RIFF00000000JUNK', 'ascii'));
    const partialPng7 = dataUrl('png', PNG_SIG.subarray(0, 7));
    const bad: Array<[string, string]> = [
      ['declared png with JPEG bytes', jpegBytesAsPng],
      ['declared jpeg with PNG bytes', pngBytesAsJpeg],
      ['11-byte RIFF-only WebP', riffOnly11],
      ['WebP missing WEBP chunk', riffMissingWebp],
      ['7-byte partial PNG signature', partialPng7],
    ];
    for (const [label, src] of bad) {
      const put = await api('PUT', `/projects/${slug}/canvas`, { nodes: [imageNode('img-bad', src)], edges: [] });
      assert.strictEqual(put.status, 400, `${label} rejected`);
      assert.match(String(put.json.error), /image nodes require a valid image data URL/, `${label} error`);
      const got = (await api('GET', `/projects/${slug}/canvas`)).json;
      assert.strictEqual(got.nodes.length, 1, `${label}: stored board untouched`);
      assert.strictEqual(got.nodes[0].src, seed, `${label}: previous image preserved`);
    }

    for (const [label, src] of [
      ['GIF87a', gifSrc('gif87', 'GIF87a')],
      ['GIF89a', gifSrc('gif89', 'GIF89a')],
    ] as Array<[string, string]>) {
      const put = await api('PUT', `/projects/${slug}/canvas`, { nodes: [imageNode('img-1', src)], edges: [] });
      assert.strictEqual(put.status, 200, `${label} accepted: ${JSON.stringify(put.json)}`);
      assert.strictEqual(put.json.nodes[0].src, src);
    }
  });

  test('image cap: seventh image rejected in strict save and via node-add op, board unchanged', async () => {
    const slug = await createTestProject('cv-img-cap');
    const six = Array.from({ length: MAX_IMAGES }, (_, i) => imageNode(`cap-img-${i}`, pngSrc(`cap-${i}`)));
    const atCap = await api('PUT', `/projects/${slug}/canvas`, { nodes: six, edges: [] });
    assert.strictEqual(atCap.status, 200, `at cap: ${JSON.stringify(atCap.json)}`);
    assert.strictEqual(atCap.json.nodes.filter((n: any) => n.type === 'image').length, MAX_IMAGES);

    const seventh = imageNode('cap-img-extra', pngSrc('cap-extra'));
    const overCap = await api('PUT', `/projects/${slug}/canvas`, { nodes: [...six, seventh], edges: [] });
    assert.strictEqual(overCap.status, 400, 'strict save over the image cap rejected');
    assert.strictEqual(overCap.json.error, `Too many canvas images (max ${MAX_IMAGES})`);

    const viaOp = await api('POST', `/projects/${slug}/canvas/ops`, { ops: [{ op: 'node-add', node: seventh }] });
    assert.strictEqual(viaOp.status, 400, 'node-add over the image cap rejected');
    assert.strictEqual(viaOp.json.error, `Too many canvas images (max ${MAX_IMAGES})`);

    const got = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(got.nodes.length, MAX_IMAGES, 'neither refusal persisted a seventh image');
    assert.ok(!got.nodes.some((n: any) => n.id === 'cap-img-extra'));
  });

  test('foreign fields on an image node are stripped on round-trip (no text/color/done/shape/align leaking through)', async () => {
    const slug = await createTestProject('cv-img-foreign');
    const dirty = imageNode('foreign-1', pngSrc('foreign-bytes'), {
      text: 'should be stripped', color: 'red', done: true, shape: 'database',
      align: 'center', fontSize: 32, textAlign: 'right',
    });
    const put = await api('PUT', `/projects/${slug}/canvas`, { nodes: [dirty], edges: [] });
    assert.strictEqual(put.status, 200, `put: ${JSON.stringify(put.json)}`);
    const got = (await api('GET', `/projects/${slug}/canvas`)).json;
    const img = got.nodes[0];
    assert.deepStrictEqual(
      Object.keys(img).sort(),
      ['alt', 'h', 'id', 'src', 'type', 'w', 'x', 'y'],
      'image node carries only its own fields after normalization'
    );
    for (const field of ['text', 'color', 'done', 'shape', 'align', 'fontSize', 'textAlign']) {
      assert.strictEqual(field in img, false, `${field} absent on the stored image`);
    }
  });

  test('mirror and AI context render [text]/[image] markers and never leak the data URL or base64 payload', async () => {
    const slug = await createTestProject('cv-miro-mirror');
    const src = pngSrc(`mirror-payload-${slug}`);
    const payload = src.slice(src.indexOf(',') + 1);
    const put = await api('PUT', `/projects/${slug}/canvas`, {
      nodes: [
        textNode('mir-text', 'Mirror heading'),
        imageNode('mir-img', src, { alt: 'Release diagram' }),
        imageNode('mir-img-bare', pngSrc('bare-image'), { alt: '' }),
        shapeNode('mir-tri', 'Watch out', 'server', { x: 400, y: 80, w: 160, h: 120 }),
      ],
      edges: [],
    });
    assert.strictEqual(put.status, 200, `put: ${JSON.stringify(put.json)}`);

    const mirror = await api('GET', `/projects/${slug}/file?path=WSD_CANVAS.md`);
    assert.strictEqual(mirror.status, 200, 'mirror written');
    assert.match(mirror.json.content, /- \[text\] Mirror heading/);
    assert.match(mirror.json.content, /- \[image\] Release diagram/);
    assert.match(mirror.json.content, /- \[image\] \(image\)/, 'alt-less image renders the placeholder');
    assert.match(mirror.json.content, /- \[shape:server\] Watch out/);
    assert.ok(!mirror.json.content.includes('data:'), 'mirror contains no data: URL');
    assert.ok(!mirror.json.content.includes(payload), 'mirror contains no base64 payload');
    assert.ok(!mirror.json.content.includes(src), 'mirror contains no image src');

    const ctx = await api('GET', `/chat/context?project=${slug}`);
    assert.strictEqual(ctx.status, 200, `context: ${JSON.stringify(ctx.json)}`);
    assert.match(ctx.json.text, /- \[text\] Mirror heading/);
    assert.match(ctx.json.text, /- \[image\] Release diagram/);
    assert.match(ctx.json.text, /- \[image\] \(image\)/);
    assert.ok(!ctx.json.text.includes('data:'), 'AI context contains no data: URL');
    assert.ok(!ctx.json.text.includes(payload), 'AI context contains no base64 payload');
    assert.ok(!ctx.json.text.includes(src), 'AI context contains no image src');
  });

  test('duplicate adds at collection caps stay idempotent for nodes, edges and sections', async () => {
    const slug = await createTestProject('cv-cap-dupes');
    const nodes = Array.from({ length: MAX_NODES }, (_, i) => node(`cap-n-${i}`, `n${i}`, { x: i, y: i }));
    const edges = Array.from({ length: MAX_EDGES }, (_, i) => {
      const from = Math.floor(i / 2);
      const to = (from + 1 + (i % 2)) % MAX_NODES;
      return edge(`cap-e-${i}`, `cap-n-${from}`, `cap-n-${to}`);
    });
    const sections = Array.from({ length: MAX_SECTIONS }, (_, i) => ({
      id: `cap-s-${i}`,
      name: `Section ${i}`,
      color: 'blue',
    }));
    const saved = await api('PUT', `/projects/${slug}/canvas`, { nodes, edges, sections });
    assert.strictEqual(saved.status, 200, `save at caps: ${JSON.stringify(saved.json)}`);
    assert.strictEqual(saved.json.edges.length, MAX_EDGES, 'generated edge pairs are unique');

    const dupes = await api('POST', `/projects/${slug}/canvas/ops`, {
      ops: [
        { op: 'node-add', node: nodes[0] },
        { op: 'edge-add', edge: edges[0] },
        { op: 'sec-add', section: sections[0] },
      ],
    });
    assert.strictEqual(dupes.status, 200, `duplicate adds: ${JSON.stringify(dupes.json)}`);
    const after = (await api('GET', `/projects/${slug}/canvas`)).json;
    assert.strictEqual(after.nodes.length, MAX_NODES);
    assert.strictEqual(after.edges.length, MAX_EDGES);
    assert.strictEqual(after.sections.length, MAX_SECTIONS);
  });
});

// Offline (no Docker project needed): the lenient loader is the path a
// hand-edited or legacy canvas.json takes, and it cannot be reached through
// the strict PUT route. It runs under the isolated harness, whose
// WSD_DATA_DIR is shared with the server child.
describe('Project canvas Miro extension (offline lenient load)', () => {
  const DATA_DIR = process.env.WSD_DATA_DIR
    || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  const plantCanvas = (slug: string, nodes: unknown[]): string => {
    const dir = path.join(DATA_DIR, 'projects', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'canvas.json'), JSON.stringify({ version: 1, nodes, edges: [], updatedAt: null }), 'utf8');
    return dir;
  };

  test('image caps are pinned at the backend contract values', () => {
    assert.strictEqual(MAX_IMAGES, 6);
    assert.strictEqual(MAX_IMAGE_BYTES, 1_048_576);
    assert.strictEqual(MAX_IMAGE_DATA_URL, 1_400_000);
  });

  test('lenient load drops invalid and over-cap images, strips foreign fields, and normalizes a bogus shape to rect', () => {
    const slug = uniqueId('canvas-lenient');
    const dir = plantCanvas(slug, [
      imageNode('ok-1', pngSrc('lenient-1'), { text: 'strip me', color: 'red', done: true, shape: 'database' }),
      imageNode('bad-svg', `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`),
      imageNode('bad-https', 'https://example.com/x.png'),
      imageNode('bad-b64', 'data:image/png;base64,%%%'),
      imageNode('bad-sig-png', dataUrl('png', Buffer.concat([JPEG_SIG, Buffer.from('lenient-jpeg')]))),
      imageNode('bad-sig-jpeg', dataUrl('jpeg', Buffer.concat([PNG_SIG, Buffer.from('lenient-png')]))),
      imageNode('bad-sig-partial', dataUrl('png', PNG_SIG.subarray(0, 7))),
      imageNode('bad-sig-riff', dataUrl('webp', Buffer.from('RIFF0000000', 'ascii'))),
      imageNode('bad-big', dataUrl('png', Buffer.concat([PNG_SIG, Buffer.alloc(MAX_IMAGE_BYTES + 1 - PNG_SIG.length, 0x62)]))),
      imageNode('bad-long', `data:image/png;base64,${'A'.repeat(MAX_IMAGE_DATA_URL)}`),
      ...Array.from({ length: 6 }, (_, i) => imageNode(`ok-${i + 2}`, pngSrc(`lenient-${i + 2}`))),
      { id: 'shape-bogus', type: 'shape', shape: 'hexagon', text: 'legacy', x: 0, y: 0, w: 160, h: 120, color: 'blue' },
    ]);
    try {
      const doc = loadCanvas(slug);
      const images = doc.nodes.filter((n) => n.type === 'image');
      assert.deepStrictEqual(
        images.map((n) => n.id),
        ['ok-1', 'ok-2', 'ok-3', 'ok-4', 'ok-5', 'ok-6'],
        'only the first six valid images survive a lenient load'
      );
      const first = images[0] as any;
      for (const field of ['text', 'color', 'done', 'shape']) {
        assert.strictEqual(field in first, false, `${field} stripped on lenient load`);
      }
      const shape = doc.nodes.find((n) => n.id === 'shape-bogus') as any;
      assert.strictEqual(shape.shape, 'rect', 'bogus shape kind normalizes to rect on lenient load');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('strict saveCanvas refuses an invalid image src and a seventh image', () => {
    const slug = uniqueId('canvas-strict-img');
    const dir = path.join(DATA_DIR, 'projects', slug);
    try {
      assert.throws(
        () => saveCanvas(slug, { nodes: [imageNode('x', 'https://example.com/x.png')], edges: [] }),
        /image nodes require a valid image data URL/
      );
      const seven = Array.from({ length: MAX_IMAGES + 1 }, (_, i) => imageNode(`s-${i}`, pngSrc(`strict-${i}`)));
      assert.throws(
        () => saveCanvas(slug, { nodes: seven, edges: [] }),
        new RegExp(`Too many canvas images \\(max ${MAX_IMAGES}\\)`)
      );
      assert.strictEqual(fs.existsSync(path.join(dir, 'canvas.json')), false, 'refused saves persist nothing');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('strict saveCanvas checks decoded byte signatures against the declared mime', () => {
    const slug = uniqueId('canvas-strict-signature');
    const dir = path.join(DATA_DIR, 'projects', slug);
    try {
      for (const src of [
        dataUrl('png', Buffer.concat([JPEG_SIG, Buffer.from('strict-jpeg')])),
        dataUrl('jpeg', Buffer.concat([PNG_SIG, Buffer.from('strict-png')])),
        dataUrl('png', PNG_SIG.subarray(0, 7)),
        dataUrl('webp', Buffer.from('RIFF0000000', 'ascii')),
        dataUrl('webp', Buffer.from('RIFF00000000JUNK', 'ascii')),
      ]) {
        assert.throws(
          () => saveCanvas(slug, { nodes: [imageNode('x', src)], edges: [] }),
          /image nodes require a valid image data URL/
        );
      }
      assert.strictEqual(fs.existsSync(path.join(dir, 'canvas.json')), false, 'refused saves persist nothing');
      assert.doesNotThrow(
        () => saveCanvas(slug, { nodes: [imageNode('g87', gifSrc('g87', 'GIF87a'))], edges: [] }),
        'GIF87a accepted'
      );
      assert.doesNotThrow(
        () => saveCanvas(slug, { nodes: [imageNode('g89', gifSrc('g89', 'GIF89a'))], edges: [] }),
        'GIF89a accepted'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const SHAPE_KIND_ERROR_CONTRACT = "shape nodes require shape: 'database' | 'server' | 'cloud' | 'api' | 'queue' | 'document' | 'actor' | 'rect'";
  const PROGRAMMER_SHAPES: CanvasShapeKind[] = ['database', 'server', 'cloud', 'api', 'queue', 'document', 'actor'];

  test('strict saveCanvas accepts all seven programmer shapes and clamps shape fontSize', () => {
    const slug = uniqueId('canvas-prog-shapes');
    const dir = path.join(DATA_DIR, 'projects', slug);
    try {
      const nodes = PROGRAMMER_SHAPES.map((kind) => shapeNode(`p-${kind}`, kind, kind,
        kind === 'database' ? { fontSize: 99, align: 'right', textAlign: 'left' }
          : kind === 'cloud' ? { fontSize: 5 }
            : kind === 'actor' ? { fontSize: 24.6 }
              : {}
      ));
      saveCanvas(slug, { nodes, edges: [] });
      const saved = loadCanvas(slug);
      assert.deepStrictEqual(saved.nodes.map((n) => (n as any).shape), PROGRAMMER_SHAPES);
      const byId = (id: string) => saved.nodes.find((n) => n.id === id) as any;
      assert.strictEqual(byId('p-database').fontSize, 36, 'fontSize above 36 clamps down');
      assert.strictEqual(byId('p-database').align, 'right', 'shape align preserved');
      assert.strictEqual('textAlign' in byId('p-database'), false, 'textAlign ignored on shapes');
      assert.strictEqual(byId('p-cloud').fontSize, 10, 'fontSize below 10 clamps up');
      assert.strictEqual(byId('p-actor').fontSize, 25, 'fractional fontSize rounds');
      assert.strictEqual('fontSize' in byId('p-server'), false, 'missing fontSize stays absent');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('lenient load preserves shape fontSize while coercing an unknown shape to rect', () => {
    const slug = uniqueId('canvas-lenient-font');
    const dir = plantCanvas(slug, [
      shapeNode('l-db', 'Stored', 'database', { fontSize: 24, align: 'center' }),
      shapeNode('l-bogus', 'Legacy', 'hexagon' as unknown as CanvasShapeKind, { fontSize: 18 }),
    ]);
    try {
      const doc = loadCanvas(slug);
      const byId = (id: string) => doc.nodes.find((n) => n.id === id) as any;
      assert.deepStrictEqual(
        { shape: byId('l-db').shape, fontSize: byId('l-db').fontSize, align: byId('l-db').align },
        { shape: 'database', fontSize: 24, align: 'center' }
      );
      assert.deepStrictEqual(
        { shape: byId('l-bogus').shape, fontSize: byId('l-bogus').fontSize },
        { shape: 'rect', fontSize: 18 }
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('node-patch fontSize applies to shapes while textAlign stays ignored and align still works', () => {
    const slug = uniqueId('canvas-patch-font');
    const dir = plantCanvas(slug, [shapeNode('s-font', 'Sized', 'database', { fontSize: 14 })]);
    try {
      const res = applyCanvasOps(slug, [{
        op: 'node-patch', id: 's-font', patch: { fontSize: 99, textAlign: 'right', align: 'center' },
      }]);
      const applied = res.ops.find((op) => op.op === 'node-patch') as any;
      assert.deepStrictEqual(applied.patch, { align: 'center', fontSize: 36 }, 'applied op excludes textAlign and clamps fontSize');
      const saved = res.canvas.nodes.find((n) => n.id === 's-font') as any;
      assert.strictEqual(saved.fontSize, 36);
      assert.strictEqual(saved.align, 'center');
      assert.strictEqual('textAlign' in saved, false, 'textAlign never lands on a shape');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('node-patch shape converts a shape and broadcasts the applied shape', () => {
    const slug = uniqueId('canvas-patch-shape');
    const dir = plantCanvas(slug, [shapeNode('s-conv', 'Keep me', 'rect')]);
    try {
      const res = applyCanvasOps(slug, [{ op: 'node-patch', id: 's-conv', patch: { shape: 'database' } }]);
      assert.deepStrictEqual(res.ops, [{ op: 'node-patch', id: 's-conv', patch: { shape: 'database' } }]);
      const saved = res.canvas.nodes.find((n) => n.id === 's-conv') as any;
      assert.strictEqual(saved.shape, 'database');
      assert.strictEqual(saved.text, 'Keep me');
      assert.strictEqual((loadCanvas(slug).nodes.find((n) => n.id === 's-conv') as any).shape, 'database');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('node-patch shape rejects an unknown kind with the exact contract error', () => {
    const slug = uniqueId('canvas-patch-shape-bad');
    const dir = plantCanvas(slug, [shapeNode('s-bad', 'Stable', 'database')]);
    try {
      let message = '';
      try {
        applyCanvasOps(slug, [{ op: 'node-patch', id: 's-bad', patch: { shape: 'bogus-kind' } }]);
        assert.fail('expected shape patch to throw');
      } catch (e: any) {
        message = e?.message ?? '';
      }
      assert.strictEqual(message, SHAPE_KIND_ERROR_CONTRACT);
      assert.ok(message.startsWith('shape nodes require shape:') && message.includes("'database'"), 'contract error lists database among valid shapes');
      assert.strictEqual((loadCanvas(slug).nodes.find((n) => n.id === 's-bad') as any).shape, 'database', 'rejected patch persists nothing');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('strict saveCanvas rejects an unknown shape kind with the existing contract message', () => {
    const slug = uniqueId('canvas-save-shape-bad');
    const dir = path.join(DATA_DIR, 'projects', slug);
    try {
      assert.throws(
        () => saveCanvas(slug, { nodes: [shapeNode('bad-save', 'Nope', 'hexagon' as unknown as CanvasShapeKind)], edges: [] }),
        (err: unknown) => (err as Error).message === SHAPE_KIND_ERROR_CONTRACT
      );
      assert.strictEqual(fs.existsSync(path.join(dir, 'canvas.json')), false, 'rejected save leaves no canvas file behind');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('node-patch shape on a non-shape node is silently ignored', () => {
    const slug = uniqueId('canvas-patch-nonshape');
    const dir = plantCanvas(slug, [node('n-1', 'Note')]);
    try {
      const res = applyCanvasOps(slug, [{ op: 'node-patch', id: 'n-1', patch: { shape: 'database' } }]);
      assert.deepStrictEqual(res.ops, [], 'no node-patch op is broadcast for an ignored shape field');
      assert.strictEqual('shape' in res.canvas.nodes[0], false, 'note stays a note');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('strict save rejects classic shapes (ellipse/diamond/triangle) with contract error; rect round-trips', () => {
    for (const kind of ['ellipse', 'diamond', 'triangle'] as const) {
      const slug = uniqueId(`canvas-strict-${kind}`);
      const dir = path.join(DATA_DIR, 'projects', slug);
      try {
        assert.throws(
          () => saveCanvas(slug, { nodes: [shapeNode(`bad-${kind}`, 'Nope', kind as unknown as CanvasShapeKind)], edges: [] }),
          (err: unknown) => (err as Error).message === SHAPE_KIND_ERROR_CONTRACT,
          `strict save must reject ${kind}`
        );
        assert.strictEqual(fs.existsSync(path.join(dir, 'canvas.json')), false, `rejected ${kind} leaves no file`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    const slug = uniqueId('canvas-strict-rect');
    const dir = path.join(DATA_DIR, 'projects', slug);
    try {
      const saved = saveCanvas(slug, { nodes: [shapeNode('r-1', 'Box', 'rect', { align: 'left', fontSize: 14 })], edges: [] });
      assert.strictEqual((saved.nodes[0] as any).shape, 'rect');
      assert.strictEqual((saved.nodes[0] as any).align, 'left');
      assert.strictEqual((saved.nodes[0] as any).fontSize, 14);
      const loaded = loadCanvas(slug);
      assert.strictEqual((loaded.nodes[0] as any).shape, 'rect');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('lenient load coerces ellipse to rect preserving align/fontSize/color/text', () => {
    const slug = uniqueId('canvas-lenient-ellipse');
    const dir = plantCanvas(slug, [
      shapeNode('leg-ell', 'Legacy ellipse', 'ellipse' as unknown as CanvasShapeKind, {
        align: 'right', fontSize: 22, color: 'green', x: 10, y: 20, w: 180, h: 90,
      }),
    ]);
    try {
      const doc = loadCanvas(slug);
      const n = doc.nodes.find((x) => x.id === 'leg-ell') as any;
      assert.deepStrictEqual(
        { shape: n.shape, align: n.align, fontSize: n.fontSize, color: n.color, text: n.text, x: n.x, y: n.y },
        { shape: 'rect', align: 'right', fontSize: 22, color: 'green', text: 'Legacy ellipse', x: 10, y: 20 }
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('edge labelSize: save clamps 99->36, junk omitted, patch apply+broadcast, null clears, undefined no-op', () => {
    const slug = uniqueId('canvas-edge-labelsize');
    const dir = plantCanvas(slug, [node('a', 'A'), node('b', 'B')]);
    try {
      // save clamp 99 -> 36; junk omitted
      const saved = saveCanvas(slug, {
        nodes: [node('a', 'A'), node('b', 'B')],
        edges: [
          { id: 'e-big', from: 'a', to: 'b', label: 'hi', labelSize: 99 },
          { id: 'e-junk', from: 'b', to: 'a', label: 'yo', labelSize: 'big' },
        ],
      });
      const eBig = saved.edges.find((e) => e.id === 'e-big') as any;
      const eJunk = saved.edges.find((e) => e.id === 'e-junk') as any;
      assert.strictEqual(eBig.labelSize, 36, 'labelSize 99 clamps to 36');
      assert.strictEqual('labelSize' in eJunk, false, 'junk labelSize omitted');

      // patch apply + broadcast
      const patched = applyCanvasOps(slug, [{ op: 'edge-patch', id: 'e-big', labelSize: 20 }]);
      assert.deepStrictEqual(patched.ops, [{ op: 'edge-patch', id: 'e-big', labelSize: 20 }], 'applied op broadcasts labelSize');
      assert.strictEqual((patched.canvas.edges.find((e) => e.id === 'e-big') as any).labelSize, 20);

      // null clears + broadcasts null
      const cleared = applyCanvasOps(slug, [{ op: 'edge-patch', id: 'e-big', labelSize: null }]);
      assert.deepStrictEqual(cleared.ops, [{ op: 'edge-patch', id: 'e-big', labelSize: null }], 'clear broadcasts null');
      assert.strictEqual('labelSize' in (cleared.canvas.edges.find((e) => e.id === 'e-big') as any), false, 'labelSize cleared');

      // undefined (omitted) no-op: patch with no meaningful field yields no applied op
      const noop = applyCanvasOps(slug, [{ op: 'edge-patch', id: 'e-big', label: 'kept' }]);
      assert.deepStrictEqual(noop.ops, [{ op: 'edge-patch', id: 'e-big', label: 'kept' }]);
      const before = structuredClone(noop.canvas.edges.find((e) => e.id === 'e-big'));
      // send an edge-patch that carries only an unknown/omitted labelSize (undefined) by omitting it
      const noop2 = applyCanvasOps(slug, [{ op: 'edge-patch', id: 'e-big' } as any]);
      assert.deepStrictEqual(noop2.ops, [], 'edge-patch with no label/labelSize is a no-op');
      assert.deepStrictEqual(noop2.canvas.edges.find((e) => e.id === 'e-big'), before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('frame fontSize clamps+patch applies; textAlign patch on frame still ignored', () => {
    const slug = uniqueId('canvas-frame-font');
    const dir = plantCanvas(slug, [frameNode('f-1', 'Frame', { fontSize: 99 })]);
    try {
      const loaded = loadCanvas(slug);
      assert.strictEqual((loaded.nodes[0] as any).fontSize, 36, 'frame fontSize clamped on load/save normalization');

      const patched = applyCanvasOps(slug, [{ op: 'node-patch', id: 'f-1', patch: { fontSize: 24, textAlign: 'right' } }]);
      const applied = patched.ops.find((op) => op.op === 'node-patch') as any;
      assert.deepStrictEqual(applied.patch, { fontSize: 24 }, 'textAlign not applied to frame; fontSize applied');
      const saved = patched.canvas.nodes.find((n) => n.id === 'f-1') as any;
      assert.strictEqual(saved.fontSize, 24);
      assert.strictEqual('textAlign' in saved, false, 'frame has no textAlign');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});