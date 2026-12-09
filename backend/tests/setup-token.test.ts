import { test, describe, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register(new URL('./ts-ext-resolve.mjs', import.meta.url).href);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsd-setup-token-'));
const hashFile = path.join(dataDir, 'setup.token.sha256');
const originalDataDir = process.env.WSD_DATA_DIR;
const originalSetupToken = process.env.WSD_SETUP_TOKEN;
const originalJwtSecret = process.env.JWT_SECRET;
process.env.WSD_DATA_DIR = dataDir;
process.env.JWT_SECRET = 'setup-token-suite-jwt-secret-0123456789';

const setupToken = await import('../src/services/setup-token.ts');
const userStore = await import('../src/services/user-store.ts');
const {
  initSetupToken,
  performSetup,
  verifySetupToken,
  setupTokenCandidates,
  hashSetupToken,
  isSetupTokenRequired,
  resetSetupTokenState,
} = setupToken;

after(() => {
  if (originalDataDir === undefined) delete process.env.WSD_DATA_DIR;
  else process.env.WSD_DATA_DIR = originalDataDir;
  if (originalSetupToken === undefined) delete process.env.WSD_SETUP_TOKEN;
  else process.env.WSD_SETUP_TOKEN = originalSetupToken;
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
});

function readHash(): string {
  return fs.readFileSync(hashFile, 'utf8').trim();
}

function captureLogs(fn: () => void): { log: string[]; warn: string[] } {
  const log: string[] = [];
  const warn: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: unknown[]) => { log.push(args.map(String).join(' ')); };
  console.warn = (...args: unknown[]) => { warn.push(args.map(String).join(' ')); };
  try { fn(); } finally { console.log = origLog; console.warn = origWarn; }
  return { log, warn };
}

describe('setup token (open/opt-in contract)', () => {
  test('(c) blank WSD_SETUP_TOKEN means open boot (no token required)', () => {
    process.env.WSD_SETUP_TOKEN = '   ';
    resetSetupTokenState();
    const out = captureLogs(() => { initSetupToken(); });
    const state = initSetupToken(); // memoized
    assert.deepStrictEqual(state, { source: 'open', required: false, path: null });
    assert.strictEqual(isSetupTokenRequired(), false);
    assert.strictEqual(fs.existsSync(hashFile), false);
    assert.strictEqual(out.log.some((line) => line.includes('Madar setup token:')), false);
    assert.strictEqual(out.warn.some((line) => line.includes('Madar setup token:')), false);
  });

  test('(d) legacy setup.token.sha256 is removed, open boot applies, and legacy line is logged once', () => {
    delete process.env.WSD_SETUP_TOKEN;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(hashFile, hashSetupToken('legacy-leftover-token') + '\n', 'utf8');
    assert.strictEqual(fs.existsSync(hashFile), true);

    resetSetupTokenState();
    const out = captureLogs(() => { initSetupToken(); });
    const state = initSetupToken(); // memoized
    assert.deepStrictEqual(state, { source: 'open', required: false, path: null });
    assert.strictEqual(isSetupTokenRequired(), false);
    assert.strictEqual(fs.existsSync(hashFile), false);

    const legacyLine = '[madar] First-run setup is open: ignored and removed the legacy setup token hash. Set WSD_SETUP_TOKEN to require one.';
    assert.strictEqual(out.log.filter((line) => line === legacyLine).length, 1);

    // Memoized / no re-log on subsequent init calls.
    const out2 = captureLogs(() => { initSetupToken(); });
    assert.strictEqual(out2.log.some((line) => line === legacyLine), false);
    assert.strictEqual(fs.existsSync(hashFile), false);
  });

  test('(b) WSD_SETUP_TOKEN set: env required, hash persisted, never logged, wrong token rejected', () => {
    const envToken = 'setup-env-token-abcdefghijklmnopqrstuvwxyz';
    process.env.WSD_SETUP_TOKEN = envToken;
    resetSetupTokenState();
    const out = captureLogs(() => { initSetupToken(); });
    const state = initSetupToken();

    assert.deepStrictEqual(state, { source: 'env', required: true, path: hashFile });
    assert.strictEqual(isSetupTokenRequired(), true);
    assert.strictEqual(readHash(), hashSetupToken(envToken));
    assert.ok(!readHash().includes(envToken));
    assert.strictEqual(out.log.some((line) => line.includes(envToken)), false);
    assert.strictEqual(out.warn.some((line) => line.includes(envToken)), false);
    assert.strictEqual(out.log.some((line) => line.startsWith('Madar setup token:')), false);
    assert.strictEqual(verifySetupToken([envToken]), true);
    assert.strictEqual(verifySetupToken(['wrong-token']), false);
  });

  test('(e) required mode: missing/wrong token -> 401 invalid_setup_token, no user created, hash remains', async () => {
    // (b) left env token configured and required.
    assert.strictEqual(isSetupTokenRequired(), true);
    assert.strictEqual(userStore.hasUser(), false);

    const missing = await performSetup({ username: 'owner', password: 'long-enough-password', bodyToken: undefined });
    assert.deepStrictEqual(missing, {
      ok: false,
      status: 401,
      error: 'invalid_setup_token',
      message: 'A valid setup token is required.',
    });

    const wrong = await performSetup({ username: 'owner', password: 'long-enough-password', bodyToken: 'wrong-token', headerToken: 'also-wrong' });
    assert.deepStrictEqual(wrong, {
      ok: false,
      status: 401,
      error: 'invalid_setup_token',
      message: 'A valid setup token is required.',
    });

    assert.strictEqual(userStore.hasUser(), false);
    assert.strictEqual(fs.existsSync(hashFile), true);
    assert.strictEqual(readHash(), hashSetupToken('setup-env-token-abcdefghijklmnopqrstuvwxyz'));
  });

  test('(f) required mode: valid token but weak/missing credentials -> 400 invalid_setup_request', async () => {
    const envToken = 'setup-env-token-abcdefghijklmnopqrstuvwxyz';
    const missing = await performSetup({ username: '', password: '', bodyToken: envToken });
    assert.deepStrictEqual(missing, {
      ok: false,
      status: 400,
      error: 'invalid_setup_request',
      message: 'Username and password are required.',
    });

    const shortPassword = await performSetup({ username: 'owner', password: 'short', bodyToken: envToken });
    assert.deepStrictEqual(shortPassword, {
      ok: false,
      status: 400,
      error: 'invalid_setup_request',
      message: 'Password must be at least 6 characters.',
    });

    assert.strictEqual(userStore.hasUser(), false);
    assert.strictEqual(fs.existsSync(hashFile), true);
  });

  test('setup token candidates are trimmed, ordered and de-duplicated', () => {
    const envToken = 'setup-env-token-abcdefghijklmnopqrstuvwxyz';
    assert.deepStrictEqual(setupTokenCandidates(`  ${envToken}  `, envToken), [envToken]);
    assert.deepStrictEqual(setupTokenCandidates(undefined, envToken), [envToken]);
    assert.deepStrictEqual(setupTokenCandidates('body-token', 'header-token'), ['body-token', 'header-token']);
  });

  test('blank/non-string/wrong candidates never verify when a token is required', () => {
    assert.strictEqual(isSetupTokenRequired(), true);
    assert.strictEqual(verifySetupToken([]), false);
    assert.strictEqual(verifySetupToken([undefined, null, '', '   ', 42]), false);
    assert.strictEqual(verifySetupToken(['not-the-token']), false);
    assert.strictEqual(verifySetupToken(['not-the-token', 'setup-env-token-abcdefghijklmnopqrstuvwxyz']), true);
  });

  test('(a) open boot (no token, no hash) allows first-run setup without a token and creates admin', async () => {
    delete process.env.WSD_SETUP_TOKEN;
    // ensure no hash file lingers
    try { fs.unlinkSync(hashFile); } catch { /* noop */ }
    resetSetupTokenState();
    const out = captureLogs(() => { initSetupToken(); });
    const state = initSetupToken();

    assert.deepStrictEqual(state, { source: 'open', required: false, path: null });
    assert.strictEqual(isSetupTokenRequired(), false);
    assert.strictEqual(fs.existsSync(hashFile), false);
    assert.strictEqual(out.log.some((line) => line.startsWith('Madar setup token:')), false);
    assert.strictEqual(out.warn.some((line) => line.startsWith('Madar setup token:')), false);

    const result = await performSetup({
      username: ' owner ',
      password: 'correct-horse-battery-staple',
      // no setup token supplied
    });
    assert.strictEqual(result.ok, true);
    if (!result.ok) throw new Error('setup unexpectedly failed');
    assert.strictEqual(result.user.username, 'owner');
    assert.match(result.user.id, /^user-/);
    assert.ok(result.user.token);
    assert.strictEqual(userStore.hasUser(), true);
    assert.strictEqual(fs.existsSync(hashFile), false);
    assert.strictEqual(isSetupTokenRequired(), false);
  });

  test('(g) second setup is 409 setup_complete even without a token', async () => {
    const again = await performSetup({
      username: 'another',
      password: 'another-long-password',
    });
    assert.deepStrictEqual(again, {
      ok: false,
      status: 409,
      error: 'setup_complete',
      message: 'Setup is already complete.',
    });
  });

  test('(h) boot after successful setup reports existing-user and recreates no token/hash', () => {
    delete process.env.WSD_SETUP_TOKEN;
    resetSetupTokenState();
    const out = captureLogs(() => {
      const state = initSetupToken();
      assert.deepStrictEqual(state, { source: 'existing-user', required: false, path: null });
    });
    assert.strictEqual(isSetupTokenRequired(), false);
    assert.strictEqual(out.log.some((line) => line.startsWith('Madar setup token:')), false);
    assert.strictEqual(out.warn.some((line) => line.startsWith('Madar setup token:')), false);
    assert.strictEqual(fs.existsSync(hashFile), false);
  });

  test('(j) existing user: a stale legacy hash file is removed at boot and setup stays closed', () => {
    delete process.env.WSD_SETUP_TOKEN;
    assert.strictEqual(userStore.hasUser(), true);
    fs.writeFileSync(hashFile, hashSetupToken('stale-legacy-token') + '\n', 'utf8');
    assert.strictEqual(fs.existsSync(hashFile), true);

    resetSetupTokenState();
    const out = captureLogs(() => { initSetupToken(); });
    const state = initSetupToken(); // memoized

    assert.deepStrictEqual(state, { source: 'existing-user', required: false, path: null });
    assert.strictEqual(isSetupTokenRequired(), false);
    assert.strictEqual(fs.existsSync(hashFile), false);
    // the stale hash is never consulted, and no line claims setup is open
    assert.strictEqual(verifySetupToken(['stale-legacy-token']), false);
    assert.strictEqual(out.log.some((line) => line.includes('First-run setup is open')), false);
    const removedLine = '[madar] Setup is already complete: removed the leftover setup token hash.';
    assert.strictEqual(out.log.filter((line) => line === removedLine).length, 1);
    assert.deepStrictEqual(out.warn, []);

    // memoized: no second line, nothing left on disk
    const out2 = captureLogs(() => { initSetupToken(); });
    assert.deepStrictEqual(out2.log, []);
    assert.strictEqual(fs.existsSync(hashFile), false);
  });

  test('(k) existing user: boot with no hash file is unchanged, silent and never throws', () => {
    delete process.env.WSD_SETUP_TOKEN;
    try { fs.unlinkSync(hashFile); } catch { /* noop */ }
    resetSetupTokenState();
    const out = captureLogs(() => { initSetupToken(); });
    const state = initSetupToken();

    assert.deepStrictEqual(state, { source: 'existing-user', required: false, path: null });
    assert.strictEqual(isSetupTokenRequired(), false);
    assert.strictEqual(fs.existsSync(hashFile), false);
    assert.deepStrictEqual(out.log, []);
    assert.deepStrictEqual(out.warn, []);
  });

  test('(l) existing user: non-shape and unreadable legacy paths never throw and are left alone', () => {
    delete process.env.WSD_SETUP_TOKEN;

    // junk content is not a sha256 shape, so it is deliberately not "legacy" and survives
    fs.writeFileSync(hashFile, 'not-a-hash', 'utf8');
    resetSetupTokenState();
    const junk = captureLogs(() => { initSetupToken(); });
    assert.deepStrictEqual(junk.log, []);
    assert.deepStrictEqual(junk.warn, []);
    assert.strictEqual(fs.readFileSync(hashFile, 'utf8'), 'not-a-hash');

    // a directory sitting on the hash path cannot be read as a hash -> skipped, boot survives
    fs.unlinkSync(hashFile);
    fs.mkdirSync(hashFile);
    try {
      resetSetupTokenState();
      const dir = captureLogs(() => { initSetupToken(); });
      const state = initSetupToken();
      assert.deepStrictEqual(state, { source: 'existing-user', required: false, path: null });
      assert.strictEqual(isSetupTokenRequired(), false);
      assert.deepStrictEqual(dir.log, []);
      assert.deepStrictEqual(dir.warn, []);
      assert.strictEqual(fs.statSync(hashFile).isDirectory(), true);
    } finally {
      fs.rmdirSync(hashFile);
    }
  });

  test('(m) existing user: a planted hash does not revive setup (409 setup_complete, file gone)', async () => {
    delete process.env.WSD_SETUP_TOKEN;
    fs.writeFileSync(hashFile, hashSetupToken('stale-legacy-token') + '\n', 'utf8');
    resetSetupTokenState();
    captureLogs(() => { initSetupToken(); });
    assert.strictEqual(fs.existsSync(hashFile), false);

    const again = await performSetup({
      username: 'another',
      password: 'another-long-password',
      bodyToken: 'stale-legacy-token',
      headerToken: 'stale-legacy-token',
    });
    assert.deepStrictEqual(again, {
      ok: false,
      status: 409,
      error: 'setup_complete',
      message: 'Setup is already complete.',
    });
    assert.strictEqual(userStore.hasUser(), true);
    assert.strictEqual(fs.existsSync(hashFile), false);
  });
});

describe('setup route wiring', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src', 'index.ts'), 'utf8');

  test('(i) the route delegates to performSetup and maps the discriminated outcome', () => {
    assert.match(source, /app\.post\('\/api\/auth\/setup', authLimiter, async/);
    assert.match(source, /const result = await performSetup\(\{/);
    assert.match(source, /req\.body\?\.setupToken \?\? req\.body\?\.token/);
    assert.match(source, /req\.headers\['x-setup-token'\]/);
    assert.match(source, /res\.status\(result\.status\)\.json\(\{ error: result\.error, message: result\.message \}\)/);
    assert.match(source, /res\.status\(201\)\.json\(result\.user\)/);
    assert.doesNotMatch(source, /await setup\(\s*String\(/);
  });

  test('(i) auth status reports setupTokenRequired in both branches via isSetupTokenRequired', () => {
    assert.match(source, /import\s*\{[^}]*isSetupTokenRequired[^}]*\}\s*from '\.\/services\/setup-token';/);
    assert.match(source, /res\.json\(\{ hasUser: false, setupTokenRequired: isSetupTokenRequired\(\) \}\)/);
    assert.match(source, /res\.json\(\{ hasUser: true, setupTokenRequired: isSetupTokenRequired\(\), user:/);
  });

  test('(i) boot warns only for open setup state', () => {
    assert.match(source, /const setupState = initSetupToken\(\);/);
    assert.match(source, /if \(setupState\.source === 'open'\) \{\s*console\.warn\('\[madar\] First-run setup is OPEN: anyone who can reach this port can create the first admin account until it exists\. Set WSD_SETUP_TOKEN to require a token\.'\);/s);
  });
});
