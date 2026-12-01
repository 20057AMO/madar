import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register(new URL('./ts-ext-resolve.mjs', import.meta.url).href);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-git-credentials-'));
const previousDataDir = process.env.WSD_DATA_DIR;
process.env.WSD_DATA_DIR = root;

const credentials = await import('../src/services/git-credentials.ts');
const { commandEnvironment } = await import('../src/services/project-git.ts');

after(() => {
  if (previousDataDir === undefined) delete process.env.WSD_DATA_DIR;
  else process.env.WSD_DATA_DIR = previousDataDir;
  fs.rmSync(root, { recursive: true, force: true });
});

test('Git credentials are encrypted, host-scoped, and isolated by user', async () => {
  const tokenA = 'test-secret-alpha';
  const tokenB = 'test-secret-beta';
  await Promise.all([
    credentials.saveGitCredential('user-a', 'github.com', 'alice', tokenA),
    credentials.saveGitCredential('user-a', 'gitlab.com:8443', 'alice', 'gitlab-token-a'),
    credentials.saveGitCredential('user-b', 'github.com', 'bob', tokenB),
  ]);

  const file = fs.readFileSync(path.join(root, 'git-credentials.json'), 'utf8');
  assert.doesNotMatch(file, /test-secret-alpha|test-secret-beta|gitlab-token-a/);
  assert.match(file, /v2:/);
  assert.deepStrictEqual(await credentials.listGitCredentials('user-a'), [
    { host: 'github.com', username: 'alice' },
    { host: 'gitlab.com:8443', username: 'alice' },
  ]);
  assert.deepStrictEqual(await credentials.getGitCredentialForRemote('user-a', 'https://github.com/org/repo.git'), {
    username: 'alice',
    password: tokenA,
  });
  assert.strictEqual(await credentials.getGitCredentialForRemote('user-b', 'https://github.com/org/repo.git').then((value) => value?.password), tokenB);
  assert.strictEqual(await credentials.getGitCredentialForRemote('user-a', 'https://sub.github.com/org/repo.git'), undefined);
  assert.strictEqual(await credentials.getGitCredentialForRemote('user-a', 'ssh://git@github.com/org/repo.git'), undefined);

  assert.strictEqual(await credentials.removeGitCredential('user-a', 'github.com'), true);
  assert.deepStrictEqual(await credentials.listGitCredentials('user-a'), [
    { host: 'gitlab.com:8443', username: 'alice' },
  ]);
});

test('Git sends a saved credential only to its exact HTTPS host without putting it in argv', () => {
  const username = 'git-user';
  const password = 'personal-access-token';
  const env = commandEnvironment({ username, password }, 'https://github.com/org/repo.git');
  const header = execFileSync('git', [
    'config', '--get-urlmatch', 'http.extraHeader', 'https://github.com/org/repo.git',
  ], { env, encoding: 'utf8' }).trim();
  assert.strictEqual(header, `Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);

  assert.throws(() => execFileSync('git', [
    'config', '--get-urlmatch', 'http.extraHeader', 'https://gitlab.com/org/repo.git',
  ], { env, encoding: 'utf8', stdio: 'pipe' }));
  assert.strictEqual(env.GIT_CONFIG_VALUE_0?.includes(password), false);
});

test('Git credential hosts reject URL paths and username delimiters', async () => {
  await assert.rejects(
    credentials.saveGitCredential('user-a', 'github.com/org/repo', 'alice', 'token'),
    /host name only/i,
  );
  await assert.rejects(
    credentials.saveGitCredential('user-a', 'github.com', 'alice:other', 'token'),
    /valid Git username/i,
  );
});

test('Deleting a Madar user removes their saved Git credentials', async () => {
  await credentials.saveGitCredential('deleted-user', 'github.com', 'user', 'token');

  await credentials.removeAllGitCredentials('deleted-user');

  assert.deepStrictEqual(await credentials.listGitCredentials('deleted-user'), []);
  assert.strictEqual(await credentials.getGitCredentialForRemote('deleted-user', 'https://github.com/org/repo.git'), undefined);
});
