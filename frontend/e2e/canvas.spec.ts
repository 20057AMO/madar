import { test, expect } from './fixtures';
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
