import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

register(new URL('./ts-ext-resolve.mjs', import.meta.url).href);

const {
  checkoutProjectGitBranch,
  commitProjectGit,
  fetchProjectGit,
  isAllowedGitPushRemote,
  isAllowedGitRemote,
  listProjectGitRepositories,
  pullProjectGit,
  projectGitFetchArgs,
  projectGitFetchConfigArgs,
  pushProjectGit,
  stageProjectGitFiles,
  unstageProjectGitFiles,
} = await import('../src/services/project-git.ts');

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function createWorkspace(): { root: string; workspace: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-project-git-'));
  temporaryRoots.push(root);
  const workspace = path.join(root, 'git-test');
  fs.mkdirSync(workspace);
  return { root, workspace };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initRepository(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Madar Test');
  git(dir, 'config', 'user.email', 'madar-test@example.invalid');
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'original\n');
  git(dir, 'add', 'tracked.txt');
  git(dir, 'commit', '-q', '-m', 'initial');
}

test('Git status discovers a repository and reports tracked and untracked changes', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'updated\n');
  fs.writeFileSync(path.join(workspace, 'new.txt'), 'new file\n');

  const repos = await listProjectGitRepositories(root, 'git-test');
  assert.strictEqual(repos.length, 1);
  assert.strictEqual(repos[0].path, '');
  assert.strictEqual(repos[0].branch, 'main');
  assert.deepStrictEqual(repos[0].changes.map((change) => change.path).sort(), ['new.txt', 'tracked.txt']);
  assert(repos[0].changes.every((change) => !change.staged && change.unstaged));
  assert.match(repos[0].diff, /updated/);
});

test('Git stage and unstage preserve working-tree edits and report index state', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'updated\n');
  fs.writeFileSync(path.join(workspace, 'new.txt'), 'new file\n');

  await stageProjectGitFiles(root, 'git-test', '', ['tracked.txt', 'new.txt']);
  let repo = (await listProjectGitRepositories(root, 'git-test'))[0];
  assert(repo.changes.every((change) => change.staged && !change.unstaged));

  await unstageProjectGitFiles(root, 'git-test', '', ['tracked.txt']);
  repo = (await listProjectGitRepositories(root, 'git-test'))[0];
  assert.deepStrictEqual(
    repo.changes.map(({ path: file, staged, unstaged }) => ({ path: file, staged, unstaged })),
    [
      { path: 'new.txt', staged: true, unstaged: false },
      { path: 'tracked.txt', staged: false, unstaged: true },
    ],
  );
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'tracked.txt'), 'utf8'), 'updated\n');
});

test('Git unstage works before the repository has its first commit', async () => {
  const { root, workspace } = createWorkspace();
  fs.mkdirSync(workspace, { recursive: true });
  git(workspace, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(workspace, 'first.txt'), 'first\n');
  git(workspace, 'add', 'first.txt');

  await unstageProjectGitFiles(root, 'git-test', '', ['first.txt']);
  const repo = (await listProjectGitRepositories(root, 'git-test'))[0];
  assert.deepStrictEqual(repo.changes.map((change) => [change.path, change.staged, change.unstaged]), [
    ['first.txt', false, true],
  ]);
});

test('Git unstage restores both sides of a staged rename without touching file contents', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  git(workspace, 'mv', 'tracked.txt', 'renamed.txt');
  git(workspace, 'add', 'renamed.txt');
  const repo = (await listProjectGitRepositories(root, 'git-test'))[0];
  assert(repo.changes.some((change) => change.path === 'renamed.txt' && change.originalPath === 'tracked.txt' && change.staged));

  await unstageProjectGitFiles(root, 'git-test', '', ['renamed.txt']);
  const after = (await listProjectGitRepositories(root, 'git-test'))[0];
  assert(after.changes.every((change) => !change.staged));
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'renamed.txt'), 'utf8'), 'original\n');
});

test('Git commit creates only staged changes with the supplied author identity', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'committed\n');
  await stageProjectGitFiles(root, 'git-test', '', ['tracked.txt']);

  const result = await commitProjectGit(
    root,
    'git-test',
    '',
    '  update tracked file  ',
    'Test Author',
    'author@example.invalid',
  );
  assert.strictEqual(result.branch, 'main');
  assert.match(result.commit, /^[a-f0-9]+$/);
  assert.strictEqual(git(workspace, 'log', '-1', '--format=%s'), 'update tracked file');
  assert.strictEqual(git(workspace, 'log', '-1', '--format=%an <%ae>'), 'Test Author <author@example.invalid>');
  assert.deepStrictEqual((await listProjectGitRepositories(root, 'git-test'))[0].changes, []);
});

test('Git commit can use the repository-configured author identity', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'committed without custom identity\n');
  await stageProjectGitFiles(root, 'git-test', '', ['tracked.txt']);

  await commitProjectGit(root, 'git-test', '', 'use configured identity', '', '');

  assert.strictEqual(git(workspace, 'log', '-1', '--format=%an <%ae>'), 'Madar Test <madar-test@example.invalid>');
});

test('Git status discovers a repository cloned into a workspace subdirectory', async () => {
  const { root, workspace } = createWorkspace();
  const nested = path.join(workspace, 'repository');
  initRepository(nested);

  const repos = await listProjectGitRepositories(root, 'git-test');
  assert.deepStrictEqual(repos.map((repo) => repo.path), ['repository']);
});

test('Git status returns an empty list for a workspace without repositories', async () => {
  const { root } = createWorkspace();
  assert.deepStrictEqual(await listProjectGitRepositories(root, 'git-test'), []);
});

test('Git push rejects an unsafe repository path before running Git', async () => {
  const { root } = createWorkspace();
  await assert.rejects(
    pushProjectGit(root, 'git-test', '../outside'),
    /Invalid path|outside/i,
  );
});

test('Git push remotes accept HTTPS and SSH and reject local or helper protocols', () => {
  assert.strictEqual(isAllowedGitPushRemote('https://github.com/org/repo.git'), true);
  assert.strictEqual(isAllowedGitPushRemote('ssh://git@github.com/org/repo.git'), true);
  assert.strictEqual(isAllowedGitPushRemote('git@github.com:org/repo.git'), true);
  assert.strictEqual(isAllowedGitPushRemote('file:///etc/passwd'), false);
  assert.strictEqual(isAllowedGitPushRemote('ext::sh -c whoami'), false);
  assert.strictEqual(isAllowedGitPushRemote('http://github.com/org/repo.git'), false);
  assert.strictEqual(isAllowedGitPushRemote('ssh://-oProxyCommand=invalid/repo'), false);
  assert.strictEqual(isAllowedGitPushRemote('-oProxyCommand@github.com:org/repo.git'), false);
});

test('Git remote policy rejects scp/file/git/ext/leading-dash URLs and SSRF metadata hosts', () => {
  const allowed = [
    'https://github.com/org/repo.git',
    'ssh://git@github.com/org/repo.git',
    'git@github.com:org/repo.git',
    'https://gitlab.com/org/repo.git',
    'https://github.com./org/repo.git',
  ];
  const rejected = [
    'file:///etc/passwd',
    'git://github.com/org/repo.git',
    'ext::sh -c whoami',
    'ext://sh -c whoami',
    'http://github.com/org/repo.git',
    'ssh://-evil/repo',
    'ssh://-oProxyCommand=invalid/repo',
    '-oProxyCommand@github.com:org/repo.git',
    'https://metadata.goog/latest/meta-data',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://100.100.100.200/latest/meta-data',
    'https://169.254.169.254/latest/meta-data',
    'https://[fe80::1]/repo',
    'https://github.com/org/repo.git\0extra',
    'https://metadata.google.internal./',
    'https://169.254.169.254./',
    'https://[::ffff:169.254.169.254]/',
    'https://[::ffff:100.100.100.200]/',
    'https://metadata.google.internal./computeMetadata/v1/',
    'https://169.254.169.254./latest/meta-data',
    'https://[::ffff:169.254.169.254]/repo',
    'https://[::ffff:100.100.100.200]/repo',
  ];
  for (const url of allowed) assert.strictEqual(isAllowedGitRemote(url), true, url);
  for (const url of rejected) assert.strictEqual(isAllowedGitRemote(url), false, url);
  assert.strictEqual(isAllowedGitPushRemote, isAllowedGitRemote);
});

test('Git commit rejects control characters in the message before spawning Git', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'updated\n');
  await stageProjectGitFiles(root, 'git-test', '', ['tracked.txt']);
  for (const message of ['ok\0injected', 'line\nbreak', 'tab\there', 'del\x7fhere']) {
    await assert.rejects(
      commitProjectGit(root, 'git-test', '', message, 'Author', 'author@example.invalid'),
      /Commit message/i,
    );
  }
});

test('Git branch rejects control characters before running Git', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  for (const branch of ['bad\0branch', 'line\nbreak', 'tab\there', 'del\x7fhere']) {
    await assert.rejects(
      checkoutProjectGitBranch(root, 'git-test', '', branch, true),
      /Invalid branch/i,
    );
  }
});

test('Git clone surfaces a fixed error and never returns raw stderr or output', () => {
  const dockerSource = fs.readFileSync(new URL('../src/services/docker-manager.ts', import.meta.url), 'utf8');
  const start = dockerSource.indexOf('export async function cloneIntoWorkspace');
  const end = dockerSource.indexOf('\nfunction repoName', start);
  assert(start > -1 && end > start);
  const body = dockerSource.slice(start, end);
  const failureStart = dockerSource.indexOf('function cloneFailure');
  assert(failureStart > -1 && failureStart < start);
  const failure = dockerSource.slice(failureStart, dockerSource.indexOf('\n}', failureStart) + 2);
  assert.match(failure, /Git clone failed/);
  assert.match(failure, /CLONE_FAILED/);
  assert.match(body, /gitArgs\(/);
  assert.match(body, /commandEnvironment\(/);
  assert.match(body, /resolveContainedPath\(/);
  assert.match(body, /fs\.mkdirSync\(target\)/);
  assert.match(body, /isAllowedGitRemote\(/);
  assert.doesNotMatch(body, /resolve\(\{[^}]*\boutput\b/);
  assert.doesNotMatch(body, /reject\(new HttpError/);
  assert.doesNotMatch(body, /\$\{[^}]*(stderr|err\.message|message)/);
  assert.doesNotMatch(body, /\b(?:stderr|stdout)\s*\+=/);

  const indexSource = fs.readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const routeStart = indexSource.indexOf("app.post('/api/projects/:slug/clone'");
  const routeEnd = indexSource.indexOf('\napp.', routeStart + 1);
  assert(routeStart > -1 && routeEnd > routeStart);
  const route = indexSource.slice(routeStart, routeEnd);
  assert.match(route, /userWriteLimiter/);
  assert.match(route, /recordAudit\('git-clone'/);
  assert.match(route, /err\.code/);
});

test('Every git spawn uses the shared argument and environment hardening', () => {
  for (const file of ['../src/services/project-git.ts', '../src/services/docker-manager.ts']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    const spawns = [...source.matchAll(/spawn\('git'/g)];
    assert(spawns.length > 0, `expected a git spawn in ${file}`);
    for (const spawn of spawns) {
      const tail = source.slice(spawn.index ?? 0, (spawn.index ?? 0) + 500);
      assert.match(tail, /gitArgs\(/, `${file} spawn is missing gitArgs`);
      assert.match(tail, /commandEnvironment\(/, `${file} spawn is missing commandEnvironment`);
    }
  }
});

test('Git push refuses a configured remote that uses a non-HTTPS/SSH transport', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  const baseCommit = git(workspace, 'rev-parse', 'HEAD');
  git(workspace, 'remote', 'add', 'origin', 'ext::invalid-helper');
  git(workspace, 'update-ref', 'refs/remotes/origin/main', baseCommit);
  git(workspace, 'config', 'branch.main.remote', 'origin');
  git(workspace, 'config', 'branch.main.merge', 'refs/heads/main');
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'local commit\n');
  git(workspace, 'add', 'tracked.txt');
  git(workspace, 'commit', '-q', '-m', 'local change');

  await assert.rejects(
    pushProjectGit(root, 'git-test', ''),
    /HTTPS or SSH/i,
  );
});

test('Git pull refuses local changes and non-HTTPS/SSH remotes', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  const baseCommit = git(workspace, 'rev-parse', 'HEAD');
  git(workspace, 'remote', 'add', 'origin', 'file:///tmp/not-a-remote');
  git(workspace, 'update-ref', 'refs/remotes/origin/main', baseCommit);
  git(workspace, 'config', 'branch.main.remote', 'origin');
  git(workspace, 'config', 'branch.main.merge', 'refs/heads/main');

  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'local edit\n');
  await assert.rejects(pullProjectGit(root, 'git-test', ''), /local changes/i);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'original\n');
  await assert.rejects(pullProjectGit(root, 'git-test', ''), /HTTPS or SSH/i);
});

test('Git branch create and switch require a clean working tree', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);

  assert.deepStrictEqual(
    await checkoutProjectGitBranch(root, 'git-test', '', 'feature/example', true),
    { branch: 'feature/example' },
  );
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'dirty\n');
  await assert.rejects(
    checkoutProjectGitBranch(root, 'git-test', '', 'main', false),
    /local changes/i,
  );
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'original\n');
  assert.deepStrictEqual(
    await checkoutProjectGitBranch(root, 'git-test', '', 'main', false),
    { branch: 'main' },
  );
  await assert.rejects(
    checkoutProjectGitBranch(root, 'git-test', '', '../outside', true),
    /Invalid branch/i,
  );
});

test('Git can create the first local branch in an empty repository', async () => {
  const { root, workspace } = createWorkspace();
  fs.mkdirSync(workspace, { recursive: true });
  git(workspace, 'init', '-q', '-b', 'main');

  assert.deepStrictEqual(
    await checkoutProjectGitBranch(root, 'git-test', '', 'first-branch', true),
    { branch: 'first-branch' },
  );
  assert.strictEqual((await listProjectGitRepositories(root, 'git-test'))[0].branch, 'first-branch');
});

test('Git status exposes fetched remote branches without treating remote HEAD as a branch', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  git(workspace, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const head = git(workspace, 'rev-parse', 'HEAD');
  git(workspace, 'update-ref', 'refs/remotes/origin/feature/example', head);

  const repo = (await listProjectGitRepositories(root, 'git-test'))[0];
  assert.deepStrictEqual(repo.remoteBranches, ['origin/feature/example']);
});

test('Git fetch includes and tracks remote branches omitted by a shallow clone refspec', () => {
  const { root } = createWorkspace();
  const source = path.join(root, 'source');
  const remote = path.join(root, 'remote.git');
  const target = path.join(root, 'target');
  initRepository(source);
  git(source, 'checkout', '-q', '-b', 'feature/test');
  fs.writeFileSync(path.join(source, 'feature.txt'), 'feature branch\n');
  git(source, 'add', 'feature.txt');
  git(source, 'commit', '-q', '-m', 'feature branch');
  git(source, 'checkout', '-q', 'main');

  git(root, 'init', '--bare', '-q', remote);
  git(root, '--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(source, 'remote', 'add', 'origin', remote);
  git(source, 'push', '-q', '--all', 'origin');
  git(root, 'clone', '-q', '--depth', '1', '--branch', 'main', pathToFileURL(remote).href, target);
  assert.strictEqual(git(target, 'config', '--get', 'remote.origin.fetch'), '+refs/heads/main:refs/remotes/origin/main');

  git(target, ...projectGitFetchConfigArgs('origin'));
  git(target, ...projectGitFetchArgs('origin'));

  assert.strictEqual(git(target, 'config', '--get', 'remote.origin.fetch'), '+refs/heads/*:refs/remotes/origin/*');
  assert.deepStrictEqual(
    git(target, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes').split(/\r?\n/).sort(),
    ['origin/feature/test', 'origin/main'],
  );
  git(target, 'checkout', '-q', '--track', '-b', 'feature/test', 'origin/feature/test');
  assert.strictEqual(git(target, 'config', '--get', 'branch.feature/test.remote'), 'origin');
  assert.strictEqual(git(target, 'config', '--get', 'branch.feature/test.merge'), 'refs/heads/feature/test');
});

test('Git can create a local tracking branch from a fetched remote branch', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  git(workspace, 'remote', 'add', 'origin', 'https://github.com/org/repo.git');
  git(workspace, 'update-ref', 'refs/remotes/origin/feature/example', git(workspace, 'rev-parse', 'HEAD'));

  assert.deepStrictEqual(
    await checkoutProjectGitBranch(root, 'git-test', '', 'feature/example', false, 'origin/feature/example'),
    { branch: 'feature/example' },
  );
  assert.strictEqual(git(workspace, 'config', '--get', 'branch.feature/example.remote'), 'origin');
  assert.strictEqual(git(workspace, 'config', '--get', 'branch.feature/example.merge'), 'refs/heads/feature/example');
});

test('Git fetch rejects an unsafe configured remote before contacting it', async () => {
  const { root, workspace } = createWorkspace();
  initRepository(workspace);
  git(workspace, 'remote', 'add', 'origin', 'file:///tmp/not-a-remote');
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'local edit\n');

  await assert.rejects(fetchProjectGit(root, 'git-test', ''), /HTTPS or SSH/i);
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'tracked.txt'), 'utf8'), 'local edit\n');
});
