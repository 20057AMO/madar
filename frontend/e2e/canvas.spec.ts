import { test, expect, type Page } from './fixtures';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BASE = 'http://localhost:3000';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readEnvValue(key: string): string | null {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return null;
  const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find((entry) => entry.trim().startsWith(`${key}=`));
  return line ? line.slice(line.indexOf('=') + 1).trim() : null;
}

// 1x1 transparent PNG — small enough to sit far under every image cap.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);
const TINY_PNG_SRC = `data:image/png;base64,${TINY_PNG.toString('base64')}`;

/** Admin token + headers read the same way the tests above do (repo .env secret, else the container's). */
function canvasAdminAuth(jti: string): { token: string; headers: Record<string, string>; secret: string } {
  const container = process.env.WSD_TEST_CONTAINER || 'wsd-pro';
  const secret = readEnvValue('JWT_SECRET') ||
    execFileSync('docker', ['exec', container, 'cat', '/app/data/jwt.secret'], { encoding: 'utf8' }).trim();
  const users = JSON.parse(execFileSync('docker', ['exec', container, 'cat', '/app/data/users.json'], { encoding: 'utf8' }));
  const admin = users.users?.find((entry: { id?: string; role?: string }) => entry.id && entry.role === 'admin')
    || users.users?.find((entry: { id?: string }) => entry.id);
  if (!admin?.id) throw new Error('No existing user is available in the running container');
  const token = jwt.sign(
    { id: admin.id, username: admin.username, role: admin.role, tv: admin.tokenVersion || 0, jti },
    secret,
    { expiresIn: '10m' }
  );
  return { token, secret, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
}

async function makeCanvasProject(prefix: string, seedNodes: unknown[] = []) {
  const auth = canvasAdminAuth(`${prefix}-e2e`);
  const slug = `${prefix}-${Date.now().toString(36)}`;
  const created = await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers: auth.headers,
    body: JSON.stringify({ name: 'Canvas Miro Test', slug }),
  });
  expect(created.status, 'create a temporary project for the Miro-node journey').toBe(201);
  if (seedNodes.length) {
    const seeded = await fetch(`${BASE}/api/projects/${slug}/canvas`, {
      method: 'PUT',
      headers: auth.headers,
      body: JSON.stringify({ version: 1, nodes: seedNodes, edges: [] }),
    });
    expect(seeded.status, 'seed the canvas board').toBe(200);
  }
  return { slug, ...auth };
}

async function readCanvasDoc(slug: string, headers: Record<string, string>) {
  const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
  expect(response.status).toBe(200);
  return response.json();
}

type CanvasPage = Page;

async function openCanvasTab(page: CanvasPage, slug: string, token: string) {
  await page.addInitScript((value) => {
    localStorage.setItem('wsd.token', value);
    localStorage.setItem('wsd.lang', 'en');
  }, token);
  await page.goto(`${BASE}/#/project/${slug}?tab=canvas`);
  await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
}

/**
 * Open the Add menu and pick an item by its accessible name (aria-label on the menuitem).
 * Always open via the unambiguous FAB id: on an EMPTY board `.cn-empty[role=button]`
 * carries the same "Add to canvas" accessible name as `#cn-add-fab`, so a role query
 * is strict-mode ambiguous there (the known Add → Text flake).
 */
async function pickFromAddMenu(page: CanvasPage, itemName: string) {
  await pickFromAddMenuByFabId(page, itemName);
}

async function pickFromAddMenuByFabId(page: CanvasPage, itemName: string) {
  await page.locator('#cn-add-fab').click();
  await page.getByRole('menuitem', { name: itemName }).click();
}

/** Parse the `.cn-world` camera (translate3d + scale) the spec already observes. */
async function canvasCamera(page: CanvasPage) {
  const style = await page.locator('.cn-world').getAttribute('style');
  const match = style?.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px,\s*0px\)\s*scale\((-?[\d.]+)\)/);
  expect(match, `parseable world camera in style: ${style}`).not.toBeNull();
  return { x: Number(match![1]), y: Number(match![2]), z: Number(match![3]) };
}

/** Absolute client point at a board offset + the world point it maps to under the live camera. */
async function boardPoint(page: CanvasPage, offsetX: number, offsetY: number) {
  const box = await page.locator('.canvas-root').boundingBox();
  expect(box, 'canvas root has a bounding box').not.toBeNull();
  const cam = await canvasCamera(page);
  return {
    client: { x: box!.x + offsetX, y: box!.y + offsetY },
    world: { x: (offsetX - cam.x) / cam.z, y: (offsetY - cam.y) / cam.z },
  };
}

test('canvas section creation works with a mouse click and persists', async ({ page }) => {
  const container = process.env.WSD_TEST_CONTAINER || 'wsd-pro';
  const secret = readEnvValue('JWT_SECRET') ||
    execFileSync('docker', ['exec', container, 'cat', '/app/data/jwt.secret'], { encoding: 'utf8' }).trim();
  const users = JSON.parse(execFileSync('docker', ['exec', container, 'cat', '/app/data/users.json'], { encoding: 'utf8' }));
  const user = users.users?.find((entry: { id?: string }) => entry.id);
  if (!user?.id) throw new Error('No existing user is available in the running container');
  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role, tv: user.tokenVersion || 0, jti: 'canvas-e2e' },
    secret,
    { expiresIn: '10m' }
  );
  const slug = `canvas-user-${Date.now().toString(36)}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const created = await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Canvas User Test', slug }),
  });
  expect(created.status, 'create a temporary project for the UI journey').toBe(201);
  try {
    const seeded = await fetch(`${BASE}/api/projects/${slug}/canvas`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        version: 1,
        nodes: [
          { id: 'loose-note', type: 'note', text: 'Loose note', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
          { id: 'match-one', type: 'note', text: 'Needle alpha', x: 320, y: 80, w: 220, h: 100, color: 'blue' },
          { id: 'match-two', type: 'note', text: 'Needle beta', x: 600, y: 80, w: 220, h: 100, color: 'green' },
        ],
        edges: [],
      }),
    });
    expect(seeded.status, 'seed one unassigned note').toBe(200);

    await page.addInitScript((value) => {
      localStorage.setItem('wsd.token', value);
      localStorage.setItem('wsd.lang', 'en');
    }, token);
    await page.goto(`${BASE}/#/project/${slug}?tab=canvas`);

    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    const sections = page.getByRole('group', { name: 'Board sections' });
    await expect(sections).toBeVisible();
    await page.locator('.cn-node[data-id="match-two"]').click();
    await page.getByRole('combobox', { name: 'Text size' }).selectOption('24');
    await page.getByRole('button', { name: 'Align text right' }).click();
    const formattedNode = page.locator('.cn-node[data-id="match-two"]');
    await expect(formattedNode).toHaveCSS('font-size', '24px');
    await expect(formattedNode).toHaveCSS('text-align', 'right');
    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      const node = canvas.nodes.find((entry: { id: string }) => entry.id === 'match-two');
      return { fontSize: node?.fontSize, textAlign: node?.textAlign };
    }).toEqual({ fontSize: 24, textAlign: 'right' });
    await formattedNode.dblclick();
    const formattedEditor = formattedNode.locator('.cn-editor');
    await expect(formattedEditor).toHaveCSS('font-size', '24px');
    await expect(formattedEditor).toHaveCSS('text-align', 'right');
    await formattedEditor.press('Escape');
    const otherFormattedNode = page.locator('.cn-node[data-id="match-one"]');
    await otherFormattedNode.click({ modifiers: ['Shift'] });
    const fontSizeControl = page.getByRole('combobox', { name: 'Text size' });
    await expect(fontSizeControl).toHaveValue('mixed');
    await expect(page.getByRole('button', { name: 'Align text left' })).toHaveAttribute('aria-pressed', 'false');
    await fontSizeControl.selectOption('20');
    await expect(formattedNode).toHaveCSS('font-size', '20px');
    await expect(otherFormattedNode).toHaveCSS('font-size', '20px');
    await expect(page.locator('.cn-node[data-id="loose-note"]')).toHaveCSS('font-size', '13px');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(formattedNode).toHaveCSS('font-size', '24px');
    await expect(otherFormattedNode).toHaveCSS('font-size', '13px');
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(formattedNode).toHaveCSS('font-size', '20px');
    await expect(otherFormattedNode).toHaveCSS('font-size', '20px');
    await page.getByRole('button', { name: 'Align text center' }).click();
    await expect(formattedNode).toHaveCSS('text-align', 'center');
    await expect(otherFormattedNode).toHaveCSS('text-align', 'center');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(formattedNode).toHaveCSS('text-align', 'right');
    await expect(otherFormattedNode).toHaveCSS('text-align', 'start');
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(formattedNode).toHaveCSS('text-align', 'center');
    await expect(otherFormattedNode).toHaveCSS('text-align', 'center');
    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      return canvas.nodes
        .filter((node: { id: string }) => node.id === 'match-one' || node.id === 'match-two')
        .map((node: { fontSize?: number; textAlign?: string }) => ({ fontSize: node.fontSize, textAlign: node.textAlign }))
        .sort((a: { fontSize?: number }, b: { fontSize?: number }) => (a.fontSize ?? 0) - (b.fontSize ?? 0));
    }).toEqual([{ fontSize: 20, textAlign: 'center' }, { fontSize: 20, textAlign: 'center' }]);
    const minimapToggle = page.getByRole('button', { name: 'Toggle board minimap' });
    await expect(minimapToggle).toBeVisible();
    await minimapToggle.click();
    const minimap = page.getByRole('button', { name: 'Board map — click to navigate' });
    await expect(minimap).toBeVisible();
    await expect(minimap.locator('.cn-minimap-node')).toHaveCount(3);
    await expect(minimap.locator('.cn-minimap-edge')).toHaveCount(0);
    const initialCamera = await page.locator('.cn-world').getAttribute('style');
    await minimap.click({ position: { x: 25, y: 30 } });
    await expect.poll(() => page.locator('.cn-world').getAttribute('style')).not.toBe(initialCamera);
    await minimapToggle.click();
    await expect(minimap).toHaveCount(0);
    await page.getByRole('button', { name: 'Canvas shortcuts' }).click();
    const shortcuts = page.getByRole('group', { name: 'Canvas shortcuts' });
    await expect(shortcuts.getByText('Find nodes')).toBeVisible();
    await expect(shortcuts.getByText('Add a sticky note')).toBeVisible();
    await page.getByRole('button', { name: 'Canvas shortcuts' }).click();
    await expect(sections.getByText('3 unassigned')).toBeVisible();
    await sections.getByRole('button', { name: 'Add your first section' }).click();
    await page.getByRole('textbox', { name: 'New section name' }).fill('Section from user test');
    await page.getByRole('button', { name: 'Create section' }).click();

    await expect(sections.getByText('Section from user test', { exact: true })).toBeVisible();
    await expect(sections.locator('.cn-section-count')).toHaveText('0');
    await expect(sections.getByText('3 unassigned')).toBeVisible();
    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      return canvas.sections?.map((section: { name: string }) => section.name) ?? [];
    }).toContain('Section from user test');

    await page.locator('.cn-node[data-id="match-one"]').click({ button: 'right' });
    await page.locator('.cn-ctx-select').selectOption({ label: 'Section from user test' });
    await expect(sections.locator('.cn-section-count')).toHaveText('1');
    await expect(sections.getByText('2 unassigned')).toBeVisible();
    await sections.getByRole('button', { name: 'Collapse section' }).click();
    await expect(page.locator('.cn-node[data-id="match-one"]')).toHaveCount(0);

    const search = page.getByRole('searchbox', { name: 'Find nodes' });
    await page.keyboard.press('Control+f');
    await expect(search).toBeFocused();
    await search.fill('needle');
    await expect(sections.getByText('2 matches')).toBeVisible();
    await expect(page.locator('.cn-node.cn-search-match')).toHaveCount(1);
    await expect(page.locator('.cn-node.cn-search-current')).toHaveCount(0);
    await search.press('Enter');
    await expect(page.locator('.cn-node.cn-search-current')).toHaveAttribute('data-id', 'match-one');
    await expect(page.locator('.cn-node[data-id="match-one"]')).toBeVisible();
    await expect(page.locator('.cn-node.cn-search-match')).toHaveCount(2);
    await expect(sections.getByRole('button', { name: 'Collapse section' })).toBeVisible();
    await expect(sections.getByText('1 of 2')).toBeVisible();
    await search.press('Enter');
    await expect(page.locator('.cn-node.cn-search-current')).toHaveAttribute('data-id', 'match-two');
    await search.press('Shift+Enter');
    await expect(page.locator('.cn-node.cn-search-current')).toHaveAttribute('data-id', 'match-one');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sections).toBeVisible();
    await expect(sections.getByText('Section from user test', { exact: true })).toBeVisible();
    await expect(search).toBeVisible();
    const mobileSearchWidth = await page.locator('.cn-board-search').evaluate((element) => element.getBoundingClientRect().width);
    expect(mobileSearchWidth).toBeGreaterThan(250);
    expect(mobileSearchWidth).toBeLessThanOrEqual(390);
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(page.locator('.cn-node.cn-search-match')).toHaveCount(0);
    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      return {
        nodes: canvas.nodes.map((node: { id: string }) => node.id).sort(),
        section: canvas.nodes.find((node: { id: string }) => node.id === 'match-one')?.section,
      };
    }).toEqual({
      nodes: ['loose-note', 'match-one', 'match-two'],
      section: expect.any(String),
    });
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas connect mode links the clicked target and persists the edge', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const container = process.env.WSD_TEST_CONTAINER || 'wsd-pro';
  const secret = readEnvValue('JWT_SECRET') ||
    execFileSync('docker', ['exec', container, 'cat', '/app/data/jwt.secret'], { encoding: 'utf8' }).trim();
  const users = JSON.parse(execFileSync('docker', ['exec', container, 'cat', '/app/data/users.json'], { encoding: 'utf8' }));
  const user = users.users?.find((entry: { id?: string }) => entry.id);
  if (!user?.id) throw new Error('No existing user is available in the running container');
  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role, tv: user.tokenVersion || 0, jti: 'canvas-connect-e2e' },
    secret,
    { expiresIn: '10m' }
  );
  const slug = `canvas-connect-${Date.now().toString(36)}-${testInfo.retry}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const created = await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Canvas Connect Test', slug }),
  });
  expect(created.status, 'create a temporary project for the UI journey').toBe(201);
  try {
    const seeded = await fetch(`${BASE}/api/projects/${slug}/canvas`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        version: 1,
        nodes: [
          { id: 'source', type: 'note', text: 'Source', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
          { id: 'target', type: 'note', text: 'Target', x: 420, y: 80, w: 220, h: 100, color: 'blue' },
        ],
        edges: [],
      }),
    });
    expect(seeded.status, 'seed two separated nodes').toBe(200);

    await page.addInitScript((value) => {
      localStorage.setItem('wsd.token', value);
      localStorage.setItem('wsd.lang', 'en');
    }, token);
    await page.goto(`${BASE}/#/project/${slug}?tab=canvas`);

    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    const source = page.locator('.cn-node[data-id="source"]');
    const target = page.locator('.cn-node[data-id="target"]');
    await expect(source).toBeVisible();
    await source.click();
    await page.getByRole('button', { name: /Connect nodes/ }).click();
    await target.click();

    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      return canvas.edges;
    }).toEqual([expect.objectContaining({ from: 'source', to: 'target' })]);

    const stressNodes = [
      { id: 'source', type: 'note', text: 'Source', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
      { id: 'target', type: 'note', text: 'Target', x: 420, y: 80, w: 220, h: 100, color: 'blue' },
      ...Array.from({ length: 198 }, (_, i) => ({
        id: `node-${i}`,
        type: 'note',
        text: `Stress node ${i}`,
        x: 40 + (i % 10) * 260,
        y: 260 + Math.floor(i / 10) * 160,
        w: 220,
        h: 100,
        color: 'green',
      })),
    ];
    const stressEdges = Array.from({ length: 399 }, (_, i) => {
      const from = Math.floor(i / 2);
      const to = (from + (i % 2) + 2) % stressNodes.length;
      return { id: `stress-${i}`, from: stressNodes[from].id, to: stressNodes[to].id };
    });
    const denseBoard = await fetch(`${BASE}/api/projects/${slug}/canvas`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        version: 1,
        nodes: stressNodes,
        edges: [{ id: 'source-target', from: 'source', to: 'target' }, ...stressEdges],
      }),
    });
    expect(denseBoard.status, 'seed a maximum-size canvas for the drag performance journey').toBe(200);
    await page.reload();
    await expect(page.locator('.cn-node')).toHaveCount(200);
    await expect(page.locator('.cn-edge')).toHaveCount(400);
    await page.getByRole('button', { name: 'Toggle board minimap' }).click();
    const denseMinimap = page.getByRole('button', { name: 'Board map — click to navigate' });
    await expect(denseMinimap.locator('.cn-minimap-node')).toHaveCount(200);
    await expect(denseMinimap.locator('.cn-minimap-edge')).toHaveCount(400);
    const cameraBeforeMinimapNavigation = await page.locator('.cn-world').getAttribute('style');
    const denseMinimapBox = await denseMinimap.boundingBox();
    expect(denseMinimapBox).not.toBeNull();
    await page.mouse.move(denseMinimapBox!.x + 25, denseMinimapBox!.y + 30);
    await page.mouse.down();
    await page.mouse.move(denseMinimapBox!.x + 150, denseMinimapBox!.y + 80, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => page.locator('.cn-world').getAttribute('style'))
      .not.toBe(cameraBeforeMinimapNavigation);
    await page.getByRole('button', { name: 'Toggle board minimap' }).click();
    await page.getByRole('button', { name: /Reset view/ }).click();

    const boardSearch = page.getByRole('searchbox', { name: 'Find nodes' });
    await boardSearch.fill('Stress node 177');
    await expect(page.locator('.cn-node.cn-search-match')).toHaveCount(1);
    await boardSearch.press('Enter');
    await expect(page.locator('.cn-node.cn-search-current')).toHaveAttribute('data-id', 'node-177');
    await expect(page.locator('.cn-node')).toHaveCount(200);
    await expect(page.locator('.cn-edge')).toHaveCount(400);
    await boardSearch.press('Escape');
    await page.getByRole('button', { name: /Reset view/ }).click();

    const dragSource = page.locator('.cn-node[data-id="source"]');
    const sourceBox = await dragSource.boundingBox();
    expect(sourceBox).not.toBeNull();
    const dragStart = { x: sourceBox!.x + sourceBox!.width / 2, y: sourceBox!.y + sourceBox!.height / 2 };
    const originalGeometry = await dragSource.evaluate((el) => ({
      left: (el as HTMLElement).style.left,
      top: (el as HTMLElement).style.top,
    }));
    const hitNodeId = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('.cn-node')?.getAttribute('data-id') ?? null, dragStart);
    expect(hitNodeId).toBe('source');
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await expect(dragSource).toHaveClass(/cn-selected/);
    await page.mouse.move(dragStart.x + 32, dragStart.y + 16, { steps: 4 });
    await page.waitForTimeout(32);
    await expect.poll(() => dragSource.evaluate((el) => (el as HTMLElement).style.transform))
      .toContain('translate3d');
    const draggingGeometry = await dragSource.evaluate((el) => ({
      left: (el as HTMLElement).style.left,
      top: (el as HTMLElement).style.top,
    }));
    expect(draggingGeometry).toEqual(originalGeometry);
    await page.mouse.up();
    await expect.poll(() => dragSource.evaluate((el) => (el as HTMLElement).style.left))
      .not.toBe(originalGeometry.left);
    await expect(dragSource).toHaveCSS('transform', 'none');

    const readCanvas = async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      expect(response.status).toBe(200);
      return response.json();
    };
    await expect.poll(async () => (await readCanvas()).nodes.find((node: { id: string }) => node.id === 'source')?.x)
      .not.toBe(40);
    const movedSource = (await readCanvas()).nodes.find((node: { id: string }) => node.id === 'source');
    expect(movedSource.y).not.toBe(80);

    await page.getByRole('button', { name: /Undo/ }).click();
    await expect.poll(async () => {
      const node = (await readCanvas()).nodes.find((item: { id: string }) => item.id === 'source');
      return { x: node?.x, y: node?.y };
    }).toEqual({ x: 40, y: 80 });
    await page.getByRole('button', { name: /Redo/ }).click();
    await expect.poll(async () => {
      const node = (await readCanvas()).nodes.find((item: { id: string }) => item.id === 'source');
      return { x: node?.x, y: node?.y };
    }).toEqual({ x: movedSource.x, y: movedSource.y });

    await dragSource.dblclick();
    const editor = page.locator('.cn-editor[data-id="source"]');
    await expect(editor).toBeFocused();
    await expect(page.locator('.cn-node')).toHaveCount(200);
    await editor.fill('Edited from the user journey');
    await editor.press('Enter');
    await expect.poll(async () =>
      (await readCanvas()).nodes.find((node: { id: string }) => node.id === 'source')?.text
    ).toBe('Edited from the user journey');

    await page.reload();
    await expect(page.locator('.cn-node[data-id="source"] .cn-text'))
      .toHaveText('Edited from the user journey');
    const resizedSource = page.locator('.cn-node[data-id="source"]');
    await resizedSource.click();
    const resizeHandle = resizedSource.locator('.cn-resize-handle');
    const resizeBox = await resizeHandle.boundingBox();
    expect(resizeBox).not.toBeNull();
    const originalWidth = await resizedSource.evaluate((el) => (el as HTMLElement).style.width);
    await page.mouse.move(resizeBox!.x + resizeBox!.width / 2, resizeBox!.y + resizeBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(resizeBox!.x + resizeBox!.width / 2 + 24, resizeBox!.y + resizeBox!.height / 2 + 20, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => resizedSource.evaluate((el) => (el as HTMLElement).style.width))
      .not.toBe(originalWidth);
    await expect.poll(async () =>
      (await readCanvas()).nodes.find((node: { id: string }) => node.id === 'source')?.w
    ).not.toBe(220);

    const canvasWrap = page.locator('.canvas-wrap');
    await page.getByRole('button', { name: 'Fullscreen' }).click();
    await expect(canvasWrap).toHaveClass(/cn-fullscreen/);
    await expect(page.locator('.cn-zoom-btn')).not.toHaveText('100%');
    const viewport = page.viewportSize();
    const fullscreenBox = await canvasWrap.boundingBox();
    const boardBox = await page.locator('.canvas-root').boundingBox();
    expect(viewport).not.toBeNull();
    expect(fullscreenBox?.height).toBeGreaterThanOrEqual((viewport?.height ?? 0) * 0.95);
    expect(boardBox?.height).toBeGreaterThan(400);

    const canvasRoot = page.locator('.canvas-root');
    const initialTrackpadZoom = await page.locator('.cn-zoom-btn').innerText();
    const beforeTrackpadPan = await page.locator('.cn-world').evaluate((el) => (el as HTMLElement).style.transform);
    await canvasRoot.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', {
        deltaX: 36,
        deltaY: 72,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        bubbles: true,
        cancelable: true,
      }));
    });
    await expect.poll(() =>
      page.locator('.cn-world').evaluate((el) => (el as HTMLElement).style.transform)
    ).not.toBe(beforeTrackpadPan);
    await expect(page.locator('.cn-zoom-btn')).toHaveText(initialTrackpadZoom);

    await canvasRoot.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -30,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        ctrlKey: true,
        clientX: 400,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      }));
    });
    await expect.poll(() => page.locator('.cn-zoom-btn').innerText()).not.toBe(initialTrackpadZoom);

    const beforeMouseWheelZoom = await page.locator('.cn-zoom-btn').innerText();
    await canvasRoot.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', {
        deltaY: 1,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        bubbles: true,
        cancelable: true,
      }));
    });
    await expect.poll(() => page.locator('.cn-zoom-btn').innerText()).not.toBe(beforeMouseWheelZoom);

    const beforePixelMouseWheelZoom = await page.locator('.cn-zoom-btn').innerText();
    await canvasRoot.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -100,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        bubbles: true,
        cancelable: true,
      }));
    });
    await expect.poll(() => page.locator('.cn-zoom-btn').innerText()).not.toBe(beforePixelMouseWheelZoom);

    const beforePan = await page.locator('.cn-world').evaluate((el) => (el as HTMLElement).style.transform);
    const start = { x: (boardBox?.x ?? 0) + 32, y: (boardBox?.y ?? 0) + 32 };
    await page.keyboard.down('Space');
    await expect(canvasRoot).toHaveClass(/cn-panning/);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 80, start.y + 50, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    await expect.poll(() =>
      page.locator('.cn-world').evaluate((el) => (el as HTMLElement).style.transform)
    ).not.toBe(beforePan);

    await page.getByRole('button', { name: 'Exit fullscreen' }).click();
    await expect(canvasWrap).not.toHaveClass(/cn-fullscreen/);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas z-order and edge labels synchronize across collaborators', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const container = process.env.WSD_TEST_CONTAINER || 'wsd-pro';
  const secret = readEnvValue('JWT_SECRET') ||
    execFileSync('docker', ['exec', container, 'cat', '/app/data/jwt.secret'], { encoding: 'utf8' }).trim();
  const users = JSON.parse(execFileSync('docker', ['exec', container, 'cat', '/app/data/users.json'], { encoding: 'utf8' }));
  const admin = users.users?.find((entry: { id?: string; role?: string }) => entry.id && entry.role === 'admin');
  if (!admin?.id) throw new Error('No admin user is available in the running container');
  const adminToken = jwt.sign(
    { id: admin.id, username: admin.username, role: admin.role, tv: admin.tokenVersion || 0, jti: 'canvas-sync-admin' },
    secret,
    { expiresIn: '10m' }
  );
  const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
  const slug = `canvas-sync-${Date.now().toString(36)}-${testInfo.retry}`;
  let projectCreated = false;
  let collaboratorId: string | null = null;

  try {
    const collaboratorResponse = await fetch(`${BASE}/api/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: `canvas-sync-${Date.now().toString(36)}`,
        password: `Canvas-sync!${Date.now().toString(36)}`,
        role: 'editor',
      }),
    });
    expect(collaboratorResponse.status, 'create an editor to produce remote canvas operations').toBe(201);
    const collaborator = await collaboratorResponse.json();
    collaboratorId = collaborator.id;
    const collaboratorToken = jwt.sign(
      {
        id: collaborator.id,
        username: collaborator.username,
        role: collaborator.role,
        tv: collaborator.tokenVersion || 0,
        jti: 'canvas-sync-editor',
      },
      secret,
      { expiresIn: '10m' }
    );
    const collaboratorHeaders = { Authorization: `Bearer ${collaboratorToken}`, 'Content-Type': 'application/json' };

    const created = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Canvas Sync Test', slug }),
    });
    expect(created.status, 'create a temporary project for the sync journey').toBe(201);
    projectCreated = true;
    const seeded = await fetch(`${BASE}/api/projects/${slug}/canvas`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        version: 1,
        nodes: [
          { id: 'sync-a', type: 'note', text: 'First', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
          { id: 'sync-b', type: 'note', text: 'Second', x: 420, y: 80, w: 220, h: 100, color: 'blue' },
          { id: 'sync-c', type: 'note', text: 'Third', x: 800, y: 80, w: 220, h: 100, color: 'green' },
        ],
        edges: [{ id: 'sync-edge', from: 'sync-a', to: 'sync-b' }],
      }),
    });
    expect(seeded.status, 'seed nodes and an unlabeled edge').toBe(200);

    await page.addInitScript((value) => {
      localStorage.setItem('wsd.token', value);
      localStorage.setItem('wsd.lang', 'en');
    }, adminToken);
    const canvasSocketReady = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Canvas WebSocket roster did not arrive')), 15_000);
      page.on('websocket', (socket) => {
        if (!socket.url().includes(`/ws/projects/${slug}/canvas`)) return;
        socket.on('framereceived', (frame) => {
          const payload = typeof frame.payload === 'string' ? frame.payload : frame.payload.toString();
          try {
            if (JSON.parse(payload).type === 'canvas-roster') {
              clearTimeout(timeout);
              resolve();
            }
          } catch { /* ignore non-JSON frames */ }
        });
      });
    });
    await page.goto(`${BASE}/#/project/${slug}?tab=canvas`);
    await expect(page.locator('.cn-node')).toHaveCount(3);
    await canvasSocketReady;

    const remoteOps = await fetch(`${BASE}/api/projects/${slug}/canvas/ops`, {
      method: 'POST',
      headers: collaboratorHeaders,
      body: JSON.stringify({
        ops: [
          { op: 'node-z', id: 'sync-a', to: 'front' },
          { op: 'edge-patch', id: 'sync-edge', label: 'Remote dependency' },
        ],
      }),
    });
    expect(remoteOps.status, 'apply remote z-order and edge-label operations').toBe(200);
    await expect.poll(() =>
      page.locator('.cn-node').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id')))
    ).toEqual(['sync-b', 'sync-c', 'sync-a']);
    await expect(page.locator('.cn-edge-label')).toHaveText('Remote dependency');

    await page.locator('.cn-edge[data-id="sync-edge"]').click({ force: true });
    const edgeLabel = page.getByRole('textbox', { name: 'Arrow label' });
    await expect(edgeLabel).toHaveValue('Remote dependency');
    await edgeLabel.fill('Edited dependency');
    await edgeLabel.press('Enter');
    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      return canvas.edges.find((edge: { id: string }) => edge.id === 'sync-edge')?.label;
    }).toBe('Edited dependency');

    await page.locator('.cn-node[data-id="sync-b"]').click();
    await page.getByRole('button', { name: 'Bring to front' }).click();
    await expect.poll(async () => {
      const response = await fetch(`${BASE}/api/projects/${slug}/canvas`, { headers });
      const canvas = await response.json();
      return canvas.nodes.map((node: { id: string }) => node.id);
    }).toEqual(['sync-c', 'sync-a', 'sync-b']);
  } finally {
    if (projectCreated) {
      await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
    }
    if (collaboratorId) {
      await fetch(`${BASE}/api/users/${collaboratorId}`, { method: 'DELETE', headers });
    }
  }
});

test('canvas Add → Text creates a text node, accepts typing, and persists after reload', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-text-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await pickFromAddMenu(page, 'Text');

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Standalone heading');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { type: string }) => entry.type === 'text');
      return node ? { text: node.text, id: node.id } : null;
    }).toEqual(expect.objectContaining({ text: 'Standalone heading' }));
    const created = (await readCanvasDoc(slug, headers)).nodes.find((entry: { type: string }) => entry.type === 'text');
    expect(created.text).toBe('Standalone heading');

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(page.locator(`.cn-node[data-id="${created.id}"] .cn-text`)).toHaveText('Standalone heading');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas Add → Image creates an image node rendering an <img>, alt edits persist, and an over-cap pick is refused with a notice', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-image-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      pickFromAddMenu(page, 'Choose an image to add to the canvas'),
    ]);
    await chooser.setFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: TINY_PNG });

    await expect(page.locator('.cn-node.image img.cn-image')).toHaveCount(1);
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { type: string }) => entry.type === 'image');
      return node ? { srcPrefix: String(node.src).slice(0, 22), hasTextField: 'text' in node } : null;
    }).toEqual({ srcPrefix: 'data:image/png;base64,', hasTextField: false });

    // Alt editing lives in the selection bar for an image node.
    const imageEl = page.locator('.cn-node.image');
    await imageEl.click();
    const altInput = page.getByRole('textbox', { name: 'Image description' });
    await expect(altInput).toBeVisible();
    await altInput.fill('Tiny diagram');
    await altInput.press('Enter');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.find((entry: { type: string }) => entry.type === 'image')?.alt;
    }).toBe('Tiny diagram');
    await expect(page.locator('.cn-node.image img.cn-image')).toHaveAttribute('alt', 'Tiny diagram');

    // A PNG over the 1 MiB cap is refused before reading — notice, no new node.
    const [bigChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      pickFromAddMenu(page, 'Choose an image to add to the canvas'),
    ]);
    await bigChooser.setFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(1_048_577, 0x07) });
    await expect(page.locator('.cn-notice')).toContainText('too large');
    await expect(page.locator('.cn-node.image')).toHaveCount(1);
    const canvas = await readCanvasDoc(slug, headers);
    expect(canvas.nodes.filter((entry: { type: string }) => entry.type === 'image')).toHaveLength(1);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas image cap: picking a seventh image shows the cap notice and adds nothing', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const sixImages = Array.from({ length: 6 }, (_, i) => ({
    id: `seed-img-${i}`, type: 'image', src: TINY_PNG_SRC, alt: `Seed ${i}`,
    x: 40 + i * 280, y: 80, w: 240, h: 160,
  }));
  const { slug, token, headers } = await makeCanvasProject(`canvas-imgcap-${testInfo.retry}`, sixImages);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node.image')).toHaveCount(6);

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      pickFromAddMenu(page, 'Choose an image to add to the canvas'),
    ]);
    await chooser.setFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: TINY_PNG });
    await expect(page.locator('.cn-notice')).toContainText('Image limit reached (6 images)');
    await expect(page.locator('.cn-node.image')).toHaveCount(6);
    const canvas = await readCanvasDoc(slug, headers);
    expect(canvas.nodes.filter((entry: { type: string }) => entry.type === 'image')).toHaveLength(6);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas shape picker creates a database shape that persists with its text', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-database-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await pickFromAddMenu(page, 'Database');

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Primary DB');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { shape?: string }) => entry.shape === 'database');
      return node ? { type: node.type, text: node.text } : null;
    }).toEqual({ type: 'shape', text: 'Primary DB' });
    await expect(page.locator('.cn-node.cn-shape-database')).toHaveCount(1);
    await expect(page.locator('.cn-node.cn-shape-database .cn-shape-body.cn-shape-database')).toHaveCount(1);

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(page.locator('.cn-node.cn-shape-database .cn-text')).toHaveText('Primary DB');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas clipboard: copying a shape+image+text selection and pasting preserves types and fields (no collapse to note)', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const seed = [
    { id: 'clip-shape', type: 'shape', shape: 'database', text: 'Fragile', x: 40, y: 80, w: 160, h: 120, color: 'red' },
    { id: 'clip-image', type: 'image', src: TINY_PNG_SRC, alt: 'Diagram', x: 320, y: 80, w: 240, h: 160 },
    { id: 'clip-text', type: 'text', text: 'Clipboard heading', x: 640, y: 80, w: 260, h: 64, color: 'blue', fontSize: 20 },
  ];
  const { slug, token, headers } = await makeCanvasProject(`canvas-clip-${testInfo.retry}`, seed);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node')).toHaveCount(3);

    // Select all (click a node first so the canvas owns keyboard focus), copy via the selection bar.
    await page.locator('.cn-node[data-id="clip-shape"]').click();
    await page.keyboard.press('Control+A');
    await page.getByRole('button', { name: 'Copy selected' }).click();
    await expect(page.locator('.cn-notice')).toContainText('Copied 3 node(s)');

    // Refocus the board, then paste — the sanitizer must keep every Miro type intact.
    await page.locator('.cn-node[data-id="clip-shape"]').click();
    await page.keyboard.press('Control+V');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.length;
    }).toBe(6);
    const canvas = await readCanvasDoc(slug, headers);
    const pasted = canvas.nodes.filter((entry: { id: string }) => !entry.id.startsWith('clip-'));
    expect(pasted).toHaveLength(3);
    const pastedShape = pasted.find((entry: any) => entry.type === 'shape');
    expect(pastedShape?.shape).toBe('database');
    expect(pastedShape?.text).toBe('Fragile');
    const pastedImage = pasted.find((entry: any) => entry.type === 'image');
    expect(pastedImage?.alt).toBe('Diagram');
    expect(pastedImage?.src).toBe(TINY_PNG_SRC);
    const pastedText = pasted.find((entry: any) => entry.type === 'text');
    expect(pastedText?.text).toBe('Clipboard heading');
    expect(pastedText?.fontSize).toBe(20);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas clipboard: old triangle payload coerces to rect on paste (no 400, no collapse)', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-clip-coerce-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    await page.evaluate(async (payload) => {
      await navigator.clipboard.writeText(payload);
    }, JSON.stringify({
      nodes: [
        { id: 'old-tri', type: 'shape', shape: 'triangle', text: 'Legacy triangle', x: 40, y: 80, w: 160, h: 120, color: 'red' },
      ],
      edges: [],
    }));

    await page.locator('.canvas-root').click({ position: { x: 16, y: 16 } });
    await page.keyboard.press('Control+V');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const n = canvas.nodes.find((entry: any) => entry.text === 'Legacy triangle');
      return n ? { type: n.type, shape: n.shape } : null;
    }).toEqual({ type: 'shape', shape: 'rect' });
    const canvas = await readCanvasDoc(slug, headers);
    const coerced = canvas.nodes.find((entry: any) => entry.text === 'Legacy triangle');
    expect(coerced?.shape).toBe('rect');
    expect(coerced?.type).toBe('shape');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas clipboard: a pasted image with non-canonical base64 trailing bits (AB==) is dropped, not collapsed to a note, and later edits still work', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-clipbad-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);

    // Paste goes through the real system-clipboard seam (pasteFromClipboard
    // reads navigator.clipboard first), so grant clipboard access and stage
    // the crafted payload exactly as a foreign app would.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    await page.evaluate(async (payload) => {
      await navigator.clipboard.writeText(payload);
    }, JSON.stringify({
      nodes: [
        { id: 'bad-img', type: 'image', src: 'data:image/png;base64,AB==', alt: 'Bad bits', x: 40, y: 80, w: 240, h: 160 },
        { id: 'good-text', type: 'text', text: 'Survives the paste', x: 360, y: 80, w: 260, h: 64, color: 'blue', fontSize: 20 },
      ],
      edges: [],
    }));

    await page.locator('.canvas-root').click({ position: { x: 16, y: 16 } });
    await page.keyboard.press('Control+V');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.map((entry: { type: string }) => entry.type);
    }).toEqual(['text']);
    const canvas = await readCanvasDoc(slug, headers);
    expect(canvas.nodes).toHaveLength(1);
    expect(canvas.nodes[0].text).toBe('Survives the paste');
    expect(canvas.nodes.some((entry: any) => entry.type === 'image' || entry.type === 'note')).toBe(false);

    // The refused image must not wedge the board: a normal add still lands.
    await pickFromAddMenu(page, 'Text');
    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('After the bad paste');
    await editor.press('Enter');
    await expect.poll(async () => {
      const after = await readCanvasDoc(slug, headers);
      return after.nodes.filter((entry: { type: string }) => entry.type === 'text').length;
    }).toBe(2);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas clipboard: pasted parent cycles (A→B→A) and self-parent are broken while valid parent chains survive', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-clipcycle-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    await page.evaluate(async (payload) => {
      await navigator.clipboard.writeText(payload);
    }, JSON.stringify({
      nodes: [
        { id: 'cycle-a', type: 'frame', text: 'A', parent: 'cycle-b', x: 40, y: 40, w: 400, h: 300 },
        { id: 'cycle-b', type: 'frame', text: 'B', parent: 'cycle-a', x: 80, y: 60, w: 400, h: 300 },
        { id: 'self-c', type: 'frame', text: 'C', parent: 'self-c', x: 600, y: 40, w: 300, h: 240 },
        { id: 'ok-parent', type: 'frame', text: 'Valid frame', x: 1000, y: 40, w: 400, h: 320 },
        { id: 'ok-child', type: 'note', text: 'Valid child', parent: 'ok-parent', x: 1100, y: 100, w: 180, h: 100 },
      ],
      edges: [],
    }));

    await page.locator('.canvas-root').click({ position: { x: 16, y: 16 } });
    await page.keyboard.press('Control+V');

    await expect.poll(async () => (await readCanvasDoc(slug, headers)).nodes.length).toBe(5);
    const canvas = await readCanvasDoc(slug, headers);
    const byId = new Map<string, any>(canvas.nodes.map((entry: any) => [entry.id, entry]));
    expect(canvas.nodes.map((entry: any) => entry.text).sort()).toEqual(['A', 'B', 'C', 'Valid child', 'Valid frame']);
    for (const node of canvas.nodes) {
      expect(node.parent, `${node.text} must not be its own parent`).not.toBe(node.id);
      const visited = new Set<string>([node.id]);
      let cur: any = node;
      while (cur.parent) {
        expect(visited.has(cur.parent), `parent chain from ${node.text} must terminate`).toBe(false);
        visited.add(cur.parent);
        cur = byId.get(cur.parent);
        expect(cur, `parent of ${node.text} must exist`).toBeDefined();
      }
    }
    const child = canvas.nodes.find((entry: any) => entry.text === 'Valid child');
    const parent = canvas.nodes.find((entry: any) => entry.text === 'Valid frame');
    expect(child.parent, 'a legitimate parent link survives sanitization').toBe(parent.id);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas clipboard: an image declared png with JPEG bytes is dropped, sibling text and valid png survive', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-clipsig-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const jpegAsPngSrc = `data:image/png;base64,${jpegBytes.toString('base64')}`;
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    await page.evaluate(async (payload) => {
      await navigator.clipboard.writeText(payload);
    }, JSON.stringify({
      nodes: [
        { id: 'wrong-sig', type: 'image', src: jpegAsPngSrc, alt: 'Wrong signature', x: 40, y: 80, w: 240, h: 160 },
        { id: 'good-png', type: 'image', src: TINY_PNG_SRC, alt: 'Real PNG', x: 320, y: 80, w: 240, h: 160 },
        { id: 'good-text', type: 'text', text: 'Survives the paste', x: 600, y: 80, w: 260, h: 64, color: 'blue', fontSize: 20 },
      ],
      edges: [],
    }));

    await page.locator('.canvas-root').click({ position: { x: 16, y: 16 } });
    await page.keyboard.press('Control+V');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.map((entry: { type: string }) => entry.type).sort();
    }).toEqual(['image', 'text']);
    const canvas = await readCanvasDoc(slug, headers);
    expect(canvas.nodes.find((entry: any) => entry.type === 'image')?.src).toBe(TINY_PNG_SRC);
    expect(canvas.nodes.find((entry: any) => entry.type === 'text')?.text).toBe('Survives the paste');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas read-only viewer cannot add text or image nodes', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, headers, secret } = await makeCanvasProject(`canvas-readonly-${testInfo.retry}`, [
    { id: 'seed-text', type: 'text', text: 'Seeded heading', x: 40, y: 80, w: 260, h: 64, color: 'blue' },
  ]);
  let viewerId: string | null = null;
  try {
    const viewerRes = await fetch(`${BASE}/api/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: `canvas-viewer-${Date.now().toString(36)}`, password: 'Canvas-viewer-1', role: 'viewer' }),
    });
    expect(viewerRes.status, 'create a viewer member').toBe(201);
    const viewer = await viewerRes.json();
    viewerId = viewer.id;
    const memberRes = await fetch(`${BASE}/api/projects/${slug}/members`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ userId: viewer.id, role: 'viewer' }),
    });
    expect(memberRes.status, 'add the viewer as a project member').toBe(200);
    const viewerToken = jwt.sign(
      { id: viewer.id, username: viewer.username, role: 'viewer', tv: viewer.tokenVersion || 0, jti: 'canvas-readonly-e2e' },
      secret,
      { expiresIn: '10m' }
    );

    await openCanvasTab(page, slug, viewerToken);
    await expect(page.locator('.cn-node[data-id="seed-text"] .cn-text')).toHaveText('Seeded heading');
    await expect(page.locator('#cn-add-fab')).toHaveCount(0);
    await expect(page.locator('.cn-image-input')).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Text' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Choose an image to add to the canvas' })).toHaveCount(0);
    // Selecting the node shows no editing selection bar for a viewer either.
    await page.locator('.cn-node[data-id="seed-text"]').click();
    await expect(page.getByRole('textbox', { name: 'Image description' })).toHaveCount(0);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
    if (viewerId) {
      await fetch(`${BASE}/api/users/${viewerId}`, { method: 'DELETE', headers });
    }
  }
});

test('canvas Esc commits editor text instead of discarding it', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-esc-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();
    await pickFromAddMenuByFabId(page, 'Sticky note');

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    // The hint is part of the commit-on-Esc contract: it tells the user Esc finishes.
    await expect(page.locator('.cn-editor-hint')).toContainText('Shift+Enter');
    await editor.fill('Esc commits this text');
    await editor.press('Shift+Enter');
    await editor.pressSequentially('Second line');

    await editor.press('Escape');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.find((entry: { type: string }) => entry.type === 'note')?.text ?? null;
    }).toBe('Esc commits this text\nSecond line');

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(page.locator('.cn-node .cn-text')).toContainText('Second line');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas right-click creation spawns at cursor', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-ctxpos-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    // A point well away from the board centre so a centre-spawn regression
    // (the old behaviour) lands hundreds of world units away and fails.
    const point = await boardPoint(page, 180, 150);
    await page.mouse.click(point.client.x, point.client.y, { button: 'right' });
    const ctxMenu = page.getByRole('menu', { name: 'Canvas menu' });
    await expect(ctxMenu).toBeVisible();
    await ctxMenu.getByRole('menuitem', { name: /Sticky note/ }).click();

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Spawned at cursor');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { type: string }) => entry.type === 'note');
      if (!node) return false;
      return node.text === 'Spawned at cursor'
        && Math.abs(node.x + node.w / 2 - point.world.x) < 75
        && Math.abs(node.y + node.h / 2 - point.world.y) < 75;
    }).toBe(true);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas long text auto-grows node height on commit', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-grow-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();
    await pickFromAddMenuByFabId(page, 'Sticky note');

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    // ~279 chars: at the default 220px note width this wraps far past 4 lines.
    const longText = Array.from({ length: 40 }, () => 'growth').join(' ');
    await editor.fill(longText);
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { type: string }) => entry.type === 'note');
      return node && node.text === longText ? node.h : null;
    }).not.toBeNull();
    const canvas = await readCanvasDoc(slug, headers);
    const node = canvas.nodes.find((entry: { type: string }) => entry.type === 'note');
    expect(node.h).toBeGreaterThan(100);
    expect(node.h).toBeLessThanOrEqual(900);

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(page.locator('.cn-node .cn-text')).toContainText('growth');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas CJK text auto-grows node height on commit', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  // fontSize 18 on a 220px note makes ~40 CJK chars wrap past the 100px
  // default only when wide (CJK) code points are weighted ~2x per line.
  const { slug, token, headers } = await makeCanvasProject(`canvas-grow-cjk-${testInfo.retry}`, [
    { id: 'cjk-note', type: 'note', text: '', x: 40, y: 80, w: 220, h: 100, color: 'yellow', fontSize: 18 },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    const nodeEl = page.locator('.cn-node[data-id="cjk-note"]');
    await expect(nodeEl).toBeVisible();
    await nodeEl.dblclick();
    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    const cjkText = '规划画布自动增高验证中文字符宽度计算与换行处理规则确保每一行都不会被截断而是自动扩展';
    expect([...cjkText].length).toBeGreaterThanOrEqual(40);
    expect([...cjkText].length).toBeLessThanOrEqual(45);
    await editor.fill(cjkText);
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { id: string }) => entry.id === 'cjk-note');
      if (!node || node.text !== cjkText || !(node.h > 100 && node.h <= 900)) return null;
      return node.h;
    }).not.toBeNull();
    const canvas = await readCanvasDoc(slug, headers);
    const node = canvas.nodes.find((entry: { id: string }) => entry.id === 'cjk-note');
    expect(node.h).toBeGreaterThan(100);
    expect(node.h).toBeLessThanOrEqual(900);

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(page.locator('.cn-node .cn-text')).toContainText('中文字符宽度');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas just-added empty node is removed on close, pre-existing empty survives', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  // Part 1: a node created in this session and closed empty must not linger.
  const first = await makeCanvasProject(`canvas-justadded-${testInfo.retry}`);
  try {
    await openCanvasTab(page, first.slug, first.token);
    await expect(page.locator('.cn-empty')).toBeVisible();
    await pickFromAddMenuByFabId(page, 'Sticky note');
    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    // Prove the empty node actually reached the server before closing it,
    // so the 0-node assertion below cannot pass vacuously.
    await expect.poll(async () => (await readCanvasDoc(first.slug, first.headers)).nodes.length).toBe(1);
    await editor.press('Escape');
    await expect.poll(async () => (await readCanvasDoc(first.slug, first.headers)).nodes.length).toBe(0);
  } finally {
    await fetch(`${BASE}/api/projects/${first.slug}`, { method: 'DELETE', headers: first.headers });
  }

  // Part 2: the same empty close on a node that existed before this session
  // must leave it alone (justAddedRef is session-scoped by design).
  const second = await makeCanvasProject(`canvas-preempty-${testInfo.retry}`, [
    { id: 'pre-empty', type: 'note', text: '', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
  ]);
  try {
    await openCanvasTab(page, second.slug, second.token);
    const nodeEl = page.locator('.cn-node[data-id="pre-empty"]');
    await expect(nodeEl).toBeVisible();
    await nodeEl.dblclick();
    const editor = page.locator('.cn-editor[data-id="pre-empty"]');
    await expect(editor).toBeVisible();
    await editor.press('Escape');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(second.slug, second.headers);
      return canvas.nodes.map((entry: { id: string }) => entry.id);
    }).toEqual(['pre-empty']);
  } finally {
    await fetch(`${BASE}/api/projects/${second.slug}`, { method: 'DELETE', headers: second.headers });
  }
});

test('canvas double-click image focuses alt input', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-imgfocus-${testInfo.retry}`, [
    { id: 'seed-img', type: 'image', src: TINY_PNG_SRC, alt: 'Seed alt', x: 40, y: 80, w: 240, h: 160 },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node.image')).toHaveCount(1);

    await page.locator('.cn-node[data-id="seed-img"]').dblclick();
    const altInput = page.locator('#cn-alt-input');
    await expect(altInput).toBeVisible();
    await expect(altInput).toBeFocused();
    await altInput.fill('Focused alt text');
    await altInput.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.find((entry: { id: string }) => entry.id === 'seed-img')?.alt ?? null;
    }).toBe('Focused alt text');
    await expect(page.locator('.cn-node.image img.cn-image')).toHaveAttribute('alt', 'Focused alt text');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas shape kind converts via context menu', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers, secret } = await makeCanvasProject(`canvas-shapekind-${testInfo.retry}`, [
    { id: 'seed-rect', type: 'shape', shape: 'rect', text: 'Keep this text', x: 40, y: 80, w: 160, h: 120, color: 'yellow' },
  ]);
  let viewerId: string | null = null;
  let viewerCtx: Awaited<ReturnType<typeof browser.newContext>> | null = null;
  try {
    await openCanvasTab(page, slug, token);
    const nodeEl = page.locator('.cn-node[data-id="seed-rect"]');
    await expect(nodeEl).toBeVisible();

    await nodeEl.click({ button: 'right' });
    const ctxMenu = page.getByRole('menu', { name: 'Canvas menu' });
    await expect(ctxMenu).toBeVisible();
    await ctxMenu.getByRole('menuitem', { name: 'Database' }).click();

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { id: string }) => entry.id === 'seed-rect');
      return node ? { shape: node.shape, text: node.text } : null;
    }).toEqual({ shape: 'database', text: 'Keep this text' });
    await expect(page.locator('.cn-node[data-id="seed-rect"]')).toHaveClass(/cn-shape-database/);

    // The conversion group is an editor affordance: a read-only viewer gets
    // the node but no shape items in its context menu (and no FAB).
    const viewerRes = await fetch(`${BASE}/api/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: `canvas-shape-viewer-${Date.now().toString(36)}`, password: 'Canvas-viewer-1', role: 'viewer' }),
    });
    expect(viewerRes.status, 'create a viewer member').toBe(201);
    const viewer = await viewerRes.json();
    viewerId = viewer.id;
    const memberRes = await fetch(`${BASE}/api/projects/${slug}/members`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ userId: viewer.id, role: 'viewer' }),
    });
    expect(memberRes.status, 'add the viewer as a project member').toBe(200);
    const viewerToken = jwt.sign(
      { id: viewer.id, username: viewer.username, role: 'viewer', tv: viewer.tokenVersion || 0, jti: 'canvas-shapekind-viewer' },
      secret,
      { expiresIn: '10m' }
    );
    viewerCtx = await browser.newContext();
    const viewerPage = await viewerCtx.newPage();
    await openCanvasTab(viewerPage, slug, viewerToken);
    const viewerNode = viewerPage.locator('.cn-node[data-id="seed-rect"]');
    await expect(viewerNode).toBeVisible();
    await expect(viewerPage.locator('#cn-add-fab')).toHaveCount(0);
    await viewerNode.click({ button: 'right' });
    const viewerMenu = viewerPage.getByRole('menu', { name: 'Canvas menu' });
    for (const label of ['Rectangle', 'Ellipse', 'Diamond', 'Triangle']) {
      await expect(viewerMenu.getByRole('menuitem', { name: label })).toHaveCount(0);
    }
  } finally {
    if (viewerCtx) await viewerCtx.close().catch(() => undefined);
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
    if (viewerId) {
      await fetch(`${BASE}/api/users/${viewerId}`, { method: 'DELETE', headers });
    }
  }
});

test('canvas empty-board dblclick creates exactly one note', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-dblclick-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    const empty = page.locator('.cn-empty');
    await expect(empty).toBeVisible();

    // The placeholder's single-click path fires on the first click of the
    // pair; the dblclick handler must not add a second note on top of it.
    await empty.dblclick();
    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await expect(page.locator('.cn-node')).toHaveCount(1);
    await editor.fill('Exactly one note');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.map((entry: { type: string; text: string }) => ({ type: entry.type, text: entry.text }));
    }).toEqual([{ type: 'note', text: 'Exactly one note' }]);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas empty-board right-click menu creates a frame at cursor', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-ctxframe-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    const point = await boardPoint(page, 260, 190);
    await page.mouse.click(point.client.x, point.client.y, { button: 'right' });
    const ctxMenu = page.getByRole('menu', { name: 'Canvas menu' });
    await expect(ctxMenu).toBeVisible();
    // Classic shape rows are gone; programmer shape rows + Frame remain.
    for (const item of ['Rectangle', 'Ellipse', 'Diamond', 'Triangle']) {
      await expect(ctxMenu.getByRole('menuitem', { name: item })).toHaveCount(0);
    }
    for (const item of ['Database', 'Server', 'Cloud', 'API', 'Queue', 'Document', 'User', 'Frame']) {
      await expect(ctxMenu.getByRole('menuitem', { name: item })).toBeVisible();
    }
    await ctxMenu.getByRole('menuitem', { name: 'Frame' }).click();

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Cursor frame');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { type: string }) => entry.type === 'frame');
      if (!node) return false;
      return node.text === 'Cursor frame'
        && Math.abs(node.x + node.w / 2 - point.world.x) < 100
        && Math.abs(node.y + node.h / 2 - point.world.y) < 100;
    }).toBe(true);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas image-too-large notice formats the cap via fmtBytes (MiB)', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-overcap-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      pickFromAddMenuByFabId(page, 'Choose an image to add to the canvas'),
    ]);
    await chooser.setFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(1_048_577, 0x07) });
    await expect(page.locator('.cn-notice')).toContainText('too large');
    await expect(page.locator('.cn-notice')).toContainText('1.00 MiB');
    const canvas = await readCanvasDoc(slug, headers);
    expect(canvas.nodes).toHaveLength(0);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas FAB order places Image after Text', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-faborder-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    await page.locator('#cn-add-fab').click();
    const labels = await page.locator('#cn-add-menu .cn-add-item').evaluateAll((items) =>
      items.map((item) => item.getAttribute('aria-label')));
    const textIndex = labels.indexOf('Text');
    const imageIndex = labels.indexOf('Choose an image to add to the canvas');
    expect(textIndex, 'Text row present in the FAB menu').toBeGreaterThanOrEqual(0);
    expect(imageIndex, 'Image row present in the FAB menu').toBeGreaterThan(textIndex);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas programmer shapes create and persist database, cloud and actor nodes', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-progshapes-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    const shapes = [
      { menu: 'Database', kind: 'database', text: 'Primary store' },
      { menu: 'Cloud', kind: 'cloud', text: 'Edge cloud' },
      { menu: 'User', kind: 'actor', text: 'App user' },
    ];
    for (const { menu, kind, text } of shapes) {
      await pickFromAddMenuByFabId(page, menu);
      const editor = page.locator('.cn-editor');
      await expect(editor).toBeVisible();
      await editor.fill(text);
      await editor.press('Enter');
      await expect.poll(async () => {
        const canvas = await readCanvasDoc(slug, headers);
        return canvas.nodes.find((entry: { type: string; shape?: string }) => entry.type === 'shape' && entry.shape === kind)?.text ?? null;
      }).toBe(text);
      await expect(page.locator(`.cn-node.cn-shape-${kind} .cn-shape-body.cn-shape-${kind}`)).toHaveCount(1);
    }

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    for (const { kind, text } of shapes) {
      await expect(page.locator(`.cn-node.cn-shape-${kind} .cn-text`)).toHaveText(text);
    }
    const persisted = await readCanvasDoc(slug, headers);
    expect(persisted.nodes.map((entry: { shape?: string }) => entry.shape)).toEqual(['database', 'cloud', 'actor']);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas selection bar sets shape fontSize and alignment via align', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-shapefont-${testInfo.retry}`, [
    { id: 'fmt-db', type: 'shape', shape: 'database', text: 'Formatted shape', x: 40, y: 80, w: 160, h: 120, color: 'yellow', align: 'center' },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    const node = page.locator('.cn-node[data-id="fmt-db"]');
    await expect(node).toBeVisible();
    await node.click();

    const fontSize = page.getByRole('combobox', { name: 'Text size' });
    await expect(fontSize).toBeVisible();
    await fontSize.selectOption('24');
    await page.getByRole('button', { name: 'Align text right' }).click();

    await expect(node).toHaveCSS('font-size', '24px');
    await expect(node).toHaveCSS('text-align', 'right');
    await expect(page.getByRole('button', { name: 'Align text right' })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const saved = canvas.nodes.find((entry: { id: string }) => entry.id === 'fmt-db');
      return saved ? { fontSize: saved.fontSize, align: saved.align, textAlign: saved.textAlign ?? null } : null;
    }).toEqual({ fontSize: 24, align: 'right', textAlign: null });

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(node).toHaveCSS('font-size', '24px');
    await expect(node).toHaveCSS('text-align', 'right');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas shape kind converts rect to database via context menu and keeps its text', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-todb-${testInfo.retry}`, [
    { id: 'conv-rect', type: 'shape', shape: 'rect', text: 'Keep this label', x: 40, y: 80, w: 160, h: 120, color: 'blue' },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    const node = page.locator('.cn-node[data-id="conv-rect"]');
    await expect(node).toBeVisible();

    await node.click({ button: 'right' });
    const ctxMenu = page.getByRole('menu', { name: 'Canvas menu' });
    await expect(ctxMenu).toBeVisible();
    await ctxMenu.getByRole('menuitem', { name: 'Database' }).click();

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const saved = canvas.nodes.find((entry: { id: string }) => entry.id === 'conv-rect');
      return saved ? { shape: saved.shape, text: saved.text } : null;
    }).toEqual({ shape: 'database', text: 'Keep this label' });
    await expect(node).toHaveClass(/cn-shape-database/);
    await expect(node.locator('.cn-shape-body.cn-shape-database')).toHaveCount(1);

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(node).toHaveClass(/cn-shape-database/);
    await expect(node.locator('.cn-text')).toHaveText('Keep this label');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas full programmer journey creates, formats, converts and reloads shape nodes', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-journey-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    // Empty board -> dblclick creates a note -> type -> Esc commits.
    await page.locator('.cn-empty').dblclick();
    const noteEditor = page.locator('.cn-editor');
    await expect(noteEditor).toBeVisible();
    await noteEditor.fill('Kickoff note');
    await noteEditor.press('Escape');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const note = canvas.nodes.find((entry: { type: string }) => entry.type === 'note');
      return note ? { type: note.type, text: note.text } : null;
    }).toEqual({ type: 'note', text: 'Kickoff note' });

    // Select the committed note and change its font size via the selbar.
    const noteNode = page.locator('.cn-node.note').first();
    await noteNode.click();
    const fontSize = page.getByRole('combobox', { name: 'Text size' });
    await expect(fontSize).toBeVisible();
    await fontSize.selectOption('24');
    await expect(noteNode).toHaveCSS('font-size', '24px');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.find((entry: { type: string }) => entry.type === 'note')?.fontSize ?? null;
    }).toBe(24);

    // Right-click an empty board point -> create a database shape at cursor -> type in it.
    const point = await boardPoint(page, 760, 160);
    await page.mouse.click(point.client.x, point.client.y, { button: 'right' });
    const ctxMenu = page.getByRole('menu', { name: 'Canvas menu' });
    await expect(ctxMenu).toBeVisible();
    await ctxMenu.getByRole('menuitem', { name: 'Database' }).click();

    const shapeEditor = page.locator('.cn-editor');
    await expect(shapeEditor).toBeVisible();
    await shapeEditor.fill('Orders DB');
    await shapeEditor.press('Enter');

    let dbId: string | null = null;
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const shape = canvas.nodes.find((entry: { type: string; shape?: string }) => entry.type === 'shape' && entry.shape === 'database');
      dbId = shape?.id ?? null;
      return shape ? { text: shape.text } : null;
    }).toEqual({ text: 'Orders DB' });
    expect(dbId, 'database node id captured').toBeTruthy();
    const dbNode = page.locator(`.cn-node[data-id="${dbId}"]`);
    await expect(dbNode).toHaveClass(/cn-shape-database/);

    // Convert the database shape to cloud via the node context menu.
    await dbNode.click({ button: 'right' });
    const nodeMenu = page.getByRole('menu', { name: 'Canvas menu' });
    await expect(nodeMenu).toBeVisible();
    await nodeMenu.getByRole('menuitem', { name: 'Cloud' }).click();
    await expect(dbNode).toHaveClass(/cn-shape-cloud/);
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const shape = canvas.nodes.find((entry: { id: string }) => entry.id === dbId);
      return shape ? { shape: shape.shape, text: shape.text } : null;
    }).toEqual({ shape: 'cloud', text: 'Orders DB' });

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const note = canvas.nodes.find((entry: { type: string }) => entry.type === 'note');
      const shape = canvas.nodes.find((entry: { id: string }) => entry.id === dbId);
      return note && shape
        ? { note: { text: note.text, fontSize: note.fontSize }, shape: { shape: shape.shape, text: shape.text } }
        : null;
    }).toEqual({
      note: { text: 'Kickoff note', fontSize: 24 },
      shape: { shape: 'cloud', text: 'Orders DB' },
    });
    await expect(page.locator('.cn-node.note .cn-text')).toHaveText('Kickoff note');
    await expect(dbNode.locator('.cn-text')).toHaveText('Orders DB');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas drag-drop image creates image node near drop point', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-drop-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    const point = await boardPoint(page, 260, 180);
    const pngBase64 = TINY_PNG.toString('base64');
    await page.evaluate(
      async ({ client, base64 }) => {
        const root = document.querySelector('.canvas-root');
        if (!root) throw new Error('canvas root missing');
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const file = new File([bytes], 'drop.png', { type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new DragEvent('drop', { dataTransfer: dt, clientX: client.x, clientY: client.y, bubbles: true, cancelable: true });
        root.dispatchEvent(ev);
      },
      { client: point.client, base64: pngBase64 }
    );

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.filter((entry: { type: string }) => entry.type === 'image').length;
    }, { timeout: 15_000 }).toBe(1);

    const canvas = await readCanvasDoc(slug, headers);
    const img = canvas.nodes.find((entry: { type: string }) => entry.type === 'image') as { x: number; y: number; w: number; h: number; src: string };
    expect(String(img.src || '').startsWith('data:image/png')).toBe(true);
    const cx = img.x + img.w / 2;
    const cy = img.y + img.h / 2;
    expect(Math.abs(cx - point.world.x), `image center x near drop point (got ${cx}, want ${point.world.x})`).toBeLessThan(120);
    expect(Math.abs(cy - point.world.y), `image center y near drop point (got ${cy}, want ${point.world.y})`).toBeLessThan(120);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas drag-drop mixed files lands image and shows type notice', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-dropmix-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    const point = await boardPoint(page, 300, 200);
    const pngBase64 = TINY_PNG.toString('base64');
    await page.evaluate(
      async ({ client, base64 }) => {
        const root = document.querySelector('.canvas-root');
        if (!root) throw new Error('canvas root missing');
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const png = new File([bytes], 'ok.png', { type: 'image/png' });
        const txt = new File(['hello'], 'note.txt', { type: 'text/plain' });
        const dt = new DataTransfer();
        dt.items.add(png);
        dt.items.add(txt);
        const ev = new DragEvent('drop', { dataTransfer: dt, clientX: client.x, clientY: client.y, bubbles: true, cancelable: true });
        root.dispatchEvent(ev);
      },
      { client: point.client, base64: pngBase64 }
    );

    await expect(page.locator('.cn-notice')).toContainText('not supported');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.filter((entry: { type: string }) => entry.type === 'image').length;
    }, { timeout: 15_000 }).toBe(1);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas drag-drop is ignored for read-only viewer', async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, headers, secret } = await makeCanvasProject(`canvas-dropro-${testInfo.retry}`, [
    { id: 'seed-note', type: 'note', text: 'Locked', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
  ]);
  let viewerId: string | null = null;
  let viewerCtx: Awaited<ReturnType<typeof browser.newContext>> | null = null;
  try {
    const viewerRes = await fetch(`${BASE}/api/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: `canvas-drop-viewer-${Date.now().toString(36)}`, password: 'Canvas-viewer-1', role: 'viewer' }),
    });
    expect(viewerRes.status, 'create a viewer member').toBe(201);
    const viewer = await viewerRes.json();
    viewerId = viewer.id;
    const memberRes = await fetch(`${BASE}/api/projects/${slug}/members`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ userId: viewer.id, role: 'viewer' }),
    });
    expect(memberRes.status, 'add the viewer as a project member').toBe(200);
    const viewerToken = jwt.sign(
      { id: viewer.id, username: viewer.username, role: 'viewer', tv: viewer.tokenVersion || 0, jti: 'canvas-drop-viewer' },
      secret,
      { expiresIn: '10m' }
    );

    viewerCtx = await browser.newContext();
    const viewerPage = await viewerCtx.newPage();
    await openCanvasTab(viewerPage, slug, viewerToken);
    await expect(viewerPage.locator('.cn-node[data-id="seed-note"]')).toBeVisible();

    const box = await viewerPage.locator('.canvas-root').boundingBox();
    expect(box, 'canvas root has a bounding box').not.toBeNull();
    const pngBase64 = TINY_PNG.toString('base64');
    await viewerPage.evaluate(
      async ({ client, base64 }) => {
        const root = document.querySelector('.canvas-root');
        if (!root) throw new Error('canvas root missing');
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const file = new File([bytes], 'drop.png', { type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new DragEvent('drop', { dataTransfer: dt, clientX: client.x, clientY: client.y, bubbles: true, cancelable: true });
        root.dispatchEvent(ev);
      },
      { client: { x: box!.x + 300, y: box!.y + 200 }, base64: pngBase64 }
    );

    // Negative assertion without sleeps: poll for a few seconds that no image appears.
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes.filter((entry: { type: string }) => entry.type === 'image').length;
    }, { timeout: 3000, intervals: [400, 500, 500, 600, 1000] }).toBe(0);
    const canvas = await readCanvasDoc(slug, headers);
    expect(canvas.nodes).toHaveLength(1);
    expect(canvas.nodes[0].id).toBe('seed-note');
  } finally {
    if (viewerCtx) await viewerCtx.close().catch(() => undefined);
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
    if (viewerId) {
      await fetch(`${BASE}/api/users/${viewerId}`, { method: 'DELETE', headers });
    }
  }
});

test('canvas two-client realtime sync propagates shape and text edits', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-rt-${testInfo.retry}`, [
    { id: 'rt-rect', type: 'shape', shape: 'rect', text: 'Original', x: 40, y: 80, w: 160, h: 120, color: 'yellow' },
  ]);
  let ctxA: Awaited<ReturnType<typeof browser.newContext>> | null = null;
  let ctxB: Awaited<ReturnType<typeof browser.newContext>> | null = null;
  try {
    ctxA = await browser.newContext();
    ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    await openCanvasTab(pageA, slug, token);
    await openCanvasTab(pageB, slug, token);

    await expect(pageA.locator('.cn-node[data-id="rt-rect"]')).toBeVisible();
    await expect(pageB.locator('.cn-node[data-id="rt-rect"]')).toBeVisible();

    // A converts rect -> database; B must observe without reload.
    await pageA.locator('.cn-node[data-id="rt-rect"]').click({ button: 'right' });
    const ctxMenu = pageA.getByRole('menu', { name: 'Canvas menu' });
    await expect(ctxMenu).toBeVisible();
    await ctxMenu.getByRole('menuitem', { name: 'Database' }).click();

    await expect.poll(async () => {
      const cls = await pageB.locator('.cn-node[data-id="rt-rect"]').getAttribute('class');
      return cls || '';
    }, { timeout: 15_000 }).toContain('cn-shape-database');

    // B edits text; A must observe without reload.
    await pageB.locator('.cn-node[data-id="rt-rect"]').dblclick();
    const editorB = pageB.locator('.cn-editor');
    await expect(editorB).toBeVisible();
    await editorB.fill('Edited by B');
    await editorB.press('Enter');

    await expect.poll(async () => {
      return (await pageA.locator('.cn-node[data-id="rt-rect"] .cn-text').textContent())?.trim() || '';
    }, { timeout: 15_000 }).toBe('Edited by B');

    // Sanity: persisted doc reflects both edits.
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { id: string }) => entry.id === 'rt-rect');
      return node ? { shape: node.shape, text: node.text } : null;
    }, { timeout: 15_000 }).toEqual({ shape: 'database', text: 'Edited by B' });
  } finally {
    if (ctxA) await ctxA.close().catch(() => undefined);
    if (ctxB) await ctxB.close().catch(() => undefined);
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas PNG export downloads PNG with valid signature and dimensions', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-export-${testInfo.retry}`, [
    { id: 'ex-db', type: 'shape', shape: 'database', text: 'DB', x: 40, y: 80, w: 184, h: 132, color: 'blue' },
    { id: 'ex-img', type: 'image', src: TINY_PNG_SRC, alt: 'tiny', x: 300, y: 90, w: 120, h: 90 },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node[data-id="ex-db"]')).toBeVisible();
    await expect(page.locator('.cn-node[data-id="ex-img"]')).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export board as PNG' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.png$/);

    const filePath = await download.path();
    expect(filePath, 'download path available').toBeTruthy();
    const bytes = fs.readFileSync(filePath!);
    // PNG signature
    expect(Array.from(bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR chunk: length(4) + 'IHDR'(4) + width(4) + height(4)
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    // Pixel-perfect content not asserted (rasterized text/font varies by host).
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas multi-select applies color to all selected nodes and shows count', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-multisel-${testInfo.retry}`, [
    { id: 'n1', type: 'note', text: 'One', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
    { id: 'n2', type: 'note', text: 'Two', x: 320, y: 80, w: 220, h: 100, color: 'yellow' },
    { id: 'n3', type: 'note', text: 'Three', x: 600, y: 80, w: 220, h: 100, color: 'yellow' },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node[data-id="n1"]')).toBeVisible();

    // Select all via keyboard (board must be focused, not an input).
    await page.locator('.canvas-root').focus();
    await page.keyboard.press('Control+a');
    await expect(page.locator('.cn-node.cn-selected')).toHaveCount(3);

    const countChip = page.locator('.cn-selected-count');
    await expect(countChip).toBeVisible();
    await expect(countChip).toContainText('3 selected');

    // Scoped to selbar: per-node sticky color dots share the same aria-label.
    await page.locator('.cn-selbar').getByRole('button', { name: 'blue color' }).click();

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.nodes
        .filter((n: { id: string }) => ['n1', 'n2', 'n3'].includes(n.id))
        .map((n: { id: string; color: string }) => ({ id: n.id, color: n.color }))
        .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));
    }, { timeout: 15_000 }).toEqual([
      { id: 'n1', color: 'blue' },
      { id: 'n2', color: 'blue' },
      { id: 'n3', color: 'blue' },
    ]);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas keyboard connect (L then Enter on focused target) creates edge', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-kbdconnect-${testInfo.retry}`, [
    { id: 'src', type: 'note', text: 'Source', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
    { id: 'tgt', type: 'note', text: 'Target', x: 420, y: 80, w: 220, h: 100, color: 'blue' },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node[data-id="src"]')).toBeVisible();

    await page.locator('.cn-node[data-id="src"]').click();
    await page.keyboard.press('l');

    // Focus target node and complete via Enter (keyboard connect path).
    await page.locator('.cn-node[data-id="tgt"]').focus();
    await page.keyboard.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.edges.map((e: { from: string; to: string }) => ({ from: e.from, to: e.to }));
    }, { timeout: 15_000 }).toEqual([{ from: 'src', to: 'tgt' }]);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas T shortcut creates a text node', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-tshortcut-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-empty')).toBeVisible();

    // Focus the board root (not the placeholder button) so T is handled as a shortcut.
    await page.locator('.canvas-root').focus();
    await page.keyboard.press('t');

    // A text node opens in edit mode.
    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Shortcut text');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const texts = canvas.nodes.filter((n: { type: string }) => n.type === 'text');
      return texts.map((n: { text: string }) => n.text);
    }, { timeout: 15_000 }).toEqual(['Shortcut text']);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas live editor grow persists taller height before commit and shows Esc hint + 18px font', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-livegrow-${testInfo.retry}`, [
    { id: 'grow-note', type: 'note', text: 'seed', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    const node = page.locator('.cn-node[data-id="grow-note"]');
    await expect(node).toBeVisible();
    await node.dblclick();

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await expect(page.locator('.cn-editor-hint')).toContainText('Esc');

    // Font select exposes 18px.
    const fontOptions = await page.getByRole('combobox', { name: 'Text size' }).locator('option').evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value)
    );
    expect(fontOptions).toContain('18');

    // Type long text WITHOUT committing (no Enter/Escape/blur).
    const longText = Array.from({ length: 40 }, () => 'growth').join(' ');
    await editor.fill(longText);

    // Live-grow should persist a taller height before commit (autosave persists the rAF height patch).
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const n = canvas.nodes.find((entry: { id: string }) => entry.id === 'grow-note');
      return n?.h ?? 0;
    }, { timeout: 15_000 }).toBeGreaterThan(100);

    // Editor still open (no commit happened).
    await expect(editor).toBeVisible();
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas edge: click selects, dblclick inline label edits (Enter/Esc commit), labelSize selbar persists', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const seed = [
    { id: 'ea', type: 'note', text: 'A', x: 40, y: 80, w: 220, h: 100, color: 'yellow' },
    { id: 'eb', type: 'note', text: 'B', x: 420, y: 80, w: 220, h: 100, color: 'blue' },
  ];
  const { slug, token, headers } = await makeCanvasProject(`canvas-edgeui-${testInfo.retry}`, seed);
  try {
    // Seed edge via API (stable, no UI connect flake).
    const edgeRes = await fetch(`${BASE}/api/projects/${slug}/canvas`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ nodes: seed, edges: [{ id: 'e1', from: 'ea', to: 'eb' }], sections: [] }),
    });
    expect(edgeRes.status, 'seed edge').toBe(200);

    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node[data-id="ea"]')).toBeVisible();
    await expect(page.locator('[data-edge-hit="e1"]')).toHaveCount(1);

    // (a) Click edge hit target (midpoint of rendered edge) -> edge selected, selbar edge variant visible.
    await page.locator('[data-edge-hit="e1"]').click({ force: true });
    await expect(page.locator('.cn-selbar.cn-selbar-edge')).toBeVisible();

    // (b) dblclick edge -> inline editor visible, type "via API", Enter persists.
    await page.locator('[data-edge-hit="e1"]').dblclick({ force: true });
    const inline = page.locator('.cn-edge-inline-editor');
    await expect(inline).toBeVisible();
    await inline.fill('via API');
    await inline.press('Enter');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.edges.find((e: any) => e.id === 'e1')?.label ?? null;
    }).toBe('via API');

    // Esc-version: edit again, Esc commits (not revert).
    await page.locator('[data-edge-hit="e1"]').dblclick({ force: true });
    await expect(inline).toBeVisible();
    await inline.fill('Esc commits');
    await inline.press('Escape');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.edges.find((e: any) => e.id === 'e1')?.label ?? null;
    }).toBe('Esc commits');

    // (c) selbar labelSize select change to 20 -> doc edge labelSize===20.
    await page.locator('[data-edge-hit="e1"]').click({ force: true });
    const edgeBar = page.locator('.cn-selbar.cn-selbar-edge');
    await expect(edgeBar).toBeVisible();
    await edgeBar.getByRole('combobox', { name: 'Text size' }).selectOption('20');
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      return canvas.edges.find((e: any) => e.id === 'e1')?.labelSize ?? null;
    }).toBe(20);

    // (d) smoothness smoke: drag connected node by mouse steps; edge endpoint follows during drag.
    const edgeLine = page.locator('[data-edge-line="e1"]');
    const dBefore = await edgeLine.getAttribute('d');
    const nodeA = page.locator('.cn-node[data-id="ea"]');
    const box = await nodeA.boundingBox();
    expect(box, 'node A box').not.toBeNull();
    const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + 40, { steps: 8 });
    // Mid-drag (pointer still held): edge path d must change while dragging (syncEdgesDuringDrag).
    // Playwright keeps mouse button down across awaits in the same test, so this reads live DOM mid-drag.
    await expect.poll(async () => edgeLine.getAttribute('d'), { timeout: 5000 }).not.toBe(dBefore);
    const dMid = await edgeLine.getAttribute('d');
    await page.mouse.move(start.x + 120, start.y + 80, { steps: 4 });
    await page.mouse.up();

    const dAfter = await edgeLine.getAttribute('d');
    expect(dAfter, 'edge path changed after drag').not.toBe(dBefore);
    // Final endpoint correctness: persisted node position moved.
    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const a = canvas.nodes.find((n: any) => n.id === 'ea');
      return a ? { x: a.x > 40, y: a.y > 80 } : null;
    }).toEqual({ x: true, y: true });
    // Mid-drag proof (pointer was down) plus final moved.
    expect(dMid, 'edge path changed mid-drag while pointer held').not.toBe(dBefore);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas frame font select is visible in selbar and persists fontSize', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const seed = [
    { id: 'f1', type: 'frame', text: 'Frame title', x: 40, y: 40, w: 500, h: 300, color: 'blue' },
  ];
  const { slug, token, headers } = await makeCanvasProject(`canvas-framefont-${testInfo.retry}`, seed);
  try {
    await openCanvasTab(page, slug, token);
    const frame = page.locator('.cn-node[data-id="f1"]');
    await expect(frame).toBeVisible();
    await frame.click();

    const fontSelect = page.getByRole('combobox', { name: 'Text size' });
    await expect(fontSelect).toBeVisible();
    await fontSelect.selectOption('24');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const n = canvas.nodes.find((entry: any) => entry.id === 'f1');
      return n ? { fontSize: n.fontSize } : null;
    }).toEqual({ fontSize: 24 });
    await expect(fontSelect).toHaveValue('24');

    // Title renders larger (doc-only assertion above + select value proves selbar binding).
    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await page.locator('.cn-node[data-id="f1"]').click();
    await expect(page.getByRole('combobox', { name: 'Text size' })).toHaveValue('24');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas programmer shapes render interior icon marks (cloud/api/queue/document/actor), database none', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-marks-${testInfo.retry}`, [
    { id: 'mk-db', type: 'shape', shape: 'database', text: 'DB', x: 40, y: 80, w: 184, h: 132, color: 'blue' },
    { id: 'mk-cloud', type: 'shape', shape: 'cloud', text: 'Cloud', x: 280, y: 80, w: 180, h: 120, color: 'green' },
    { id: 'mk-api', type: 'shape', shape: 'api', text: 'API', x: 520, y: 80, w: 160, h: 120, color: 'pink' },
    { id: 'mk-queue', type: 'shape', shape: 'queue', text: 'Queue', x: 40, y: 280, w: 180, h: 110, color: 'yellow' },
    { id: 'mk-doc', type: 'shape', shape: 'document', text: 'Doc', x: 280, y: 280, w: 160, h: 130, color: 'red' },
    { id: 'mk-actor', type: 'shape', shape: 'actor', text: 'Actor', x: 520, y: 280, w: 120, h: 170, color: 'blue' },
    { id: 'mk-server', type: 'shape', shape: 'server', text: 'Server', x: 720, y: 80, w: 160, h: 150, color: 'green' },
  ]);
  try {
    await openCanvasTab(page, slug, token);

    for (const id of ['mk-cloud', 'mk-api', 'mk-queue', 'mk-doc']) {
      const mark = page.locator(`.cn-node[data-id="${id}"] .cn-shape-mark svg`);
      await expect(mark).toBeVisible();
      await expect(mark).toHaveCount(1);
    }

    const actorMark = page.locator('.cn-node[data-id="mk-actor"] .cn-actor-mark svg');
    await expect(actorMark).toBeVisible();
    await expect(actorMark).toHaveCount(1);

    const dbNode = page.locator('.cn-node[data-id="mk-db"]');
    await expect(dbNode).toBeVisible();
    await expect(dbNode.locator('.cn-shape-mark')).toHaveCount(0);
    await expect(dbNode.locator('.cn-actor-mark')).toHaveCount(0);

    // Server status lights are CSS gradients (no DOM node) — presence of the shape body only.
    const serverBody = page.locator('.cn-node[data-id="mk-server"] .cn-shape-body.cn-shape-server');
    await expect(serverBody).toBeVisible();
    const serverStyle = await serverBody.evaluate((el) => {
      const style = getComputedStyle(el);
      return { backgroundImage: style.backgroundImage, backgroundColor: style.backgroundColor };
    });
    expect(serverStyle.backgroundImage).toContain('radial-gradient');
    expect(serverStyle.backgroundImage).toContain('repeating-linear-gradient');
    // Non-transparent: resolved rgb has alpha 1 (not rgba(0, 0, 0, 0)).
    expect(serverStyle.backgroundColor.replace(/\s+/g, '')).toMatch(/^rgb\(\d+,\d+,\d+\)$|^rgba\(\d+,\d+,\d+,1\)$/);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas PNG export of icon shapes downloads valid PNG', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-export-icons-${testInfo.retry}`, [
    { id: 'ex-cloud', type: 'shape', shape: 'cloud', text: 'Cloud', x: 40, y: 80, w: 180, h: 120, color: 'blue' },
    { id: 'ex-api', type: 'shape', shape: 'api', text: 'API', x: 280, y: 80, w: 160, h: 120, color: 'green' },
    { id: 'ex-queue', type: 'shape', shape: 'queue', text: 'Queue', x: 40, y: 260, w: 180, h: 110, color: 'yellow' },
    { id: 'ex-doc', type: 'shape', shape: 'document', text: 'Doc', x: 280, y: 260, w: 160, h: 130, color: 'red' },
    { id: 'ex-server', type: 'shape', shape: 'server', text: 'Server', x: 520, y: 120, w: 160, h: 150, color: 'blue' },
  ]);
  try {
    await openCanvasTab(page, slug, token);
    await expect(page.locator('.cn-node[data-id="ex-cloud"]')).toBeVisible();
    await expect(page.locator('.cn-node[data-id="ex-server"]')).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export board as PNG' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.png$/);

    const filePath = await download.path();
    expect(filePath, 'download path available').toBeTruthy();
    const bytes = fs.readFileSync(filePath!);
    // PNG signature
    expect(Array.from(bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR chunk: length(4) + 'IHDR'(4) + width(4) + height(4)
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});
