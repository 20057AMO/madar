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

/** Open the Add menu and pick an item by its accessible name (aria-label on the menuitem). */
async function pickFromAddMenu(page: CanvasPage, itemName: string) {
  await page.getByRole('button', { name: 'Add to canvas' }).click();
  await page.getByRole('menuitem', { name: itemName }).click();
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

test('canvas shape picker creates a triangle that persists with its text', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers } = await makeCanvasProject(`canvas-triangle-${testInfo.retry}`);
  try {
    await openCanvasTab(page, slug, token);
    await pickFromAddMenu(page, 'Triangle');

    const editor = page.locator('.cn-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Warning triangle');
    await editor.press('Enter');

    await expect.poll(async () => {
      const canvas = await readCanvasDoc(slug, headers);
      const node = canvas.nodes.find((entry: { shape?: string }) => entry.shape === 'triangle');
      return node ? { type: node.type, text: node.text } : null;
    }).toEqual({ type: 'shape', text: 'Warning triangle' });
    await expect(page.locator('.cn-node.cn-shape-triangle')).toHaveCount(1);
    await expect(page.locator('.cn-node.cn-shape-triangle .cn-shape-body.cn-shape-triangle')).toHaveCount(1);

    await page.reload();
    await page.getByRole('heading', { name: /Planning canvas/ }).waitFor({ state: 'visible' });
    await expect(page.locator('.cn-node.cn-shape-triangle .cn-text')).toHaveText('Warning triangle');
  } finally {
    await fetch(`${BASE}/api/projects/${slug}`, { method: 'DELETE', headers });
  }
});

test('canvas clipboard: copying a shape+image+text selection and pasting preserves types and fields (no collapse to note)', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const seed = [
    { id: 'clip-shape', type: 'shape', shape: 'triangle', text: 'Fragile', x: 40, y: 80, w: 160, h: 120, color: 'red' },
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
    expect(pastedShape?.shape).toBe('triangle');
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

test('canvas read-only viewer cannot add text or image nodes', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { slug, token, headers, secret } = await makeCanvasProject(`canvas-readonly-${testInfo.retry}`, [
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
    await expect(page.getByRole('button', { name: 'Add to canvas' })).toHaveCount(0);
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
