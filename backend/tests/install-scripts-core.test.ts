import { test, describe } from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL = path.join(ROOT, 'scripts', 'install.sh');
const UNINSTALL = path.join(ROOT, 'scripts', 'uninstall.sh');
const UNIT_TEMPLATE = path.join(ROOT, 'packaging', 'systemd', 'madar.service');
const PORT_MANAGER_UNIT_TEMPLATE = path.join(ROOT, 'packaging', 'systemd', 'madar-port-manager.service');
const README = path.join(ROOT, 'README.md');
const INSTALL_DOC = path.join(ROOT, 'docs', 'INSTALL.md');
const RUNBOOK = path.join(ROOT, 'docs', 'PRODUCTION-DEPLOY-RUNBOOK.md');
const ROOT_ENV_EXAMPLE = path.join(ROOT, '.env.example');
const BACKEND_ENV_EXAMPLE = path.join(ROOT, 'backend', '.env.example');
const PROD_OVERLAY = path.join(ROOT, 'docker-compose.prod-tls.yml');
const NGINX_CONF = path.join(ROOT, 'deploy', 'nginx', 'madar.conf');
const PROD_BINDING = path.join(ROOT, 'scripts', 'check-prod-binding.sh');
const RENEW_SERVICE = path.join(ROOT, 'packaging', 'systemd', 'certbot-renew.service');
const RENEW_TIMER = path.join(ROOT, 'packaging', 'systemd', 'certbot-renew.timer');

const INSTALL_SRC = fs.readFileSync(INSTALL, 'utf8');
const UNINSTALL_SRC = fs.readFileSync(UNINSTALL, 'utf8');
const UNIT_SRC = fs.readFileSync(UNIT_TEMPLATE, 'utf8');
const PROD_OVERLAY_SRC = fs.readFileSync(PROD_OVERLAY, 'utf8');
const NGINX_CONF_SRC = fs.readFileSync(NGINX_CONF, 'utf8');
const PROD_BINDING_SRC = fs.readFileSync(PROD_BINDING, 'utf8');
const RENEW_SERVICE_SRC = fs.readFileSync(RENEW_SERVICE, 'utf8');
const RENEW_TIMER_SRC = fs.readFileSync(RENEW_TIMER, 'utf8');

function toBashPath(p: string): string {
  const normalized = p.replace(/\\/g, '/');
  const drive = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  return drive ? `/mnt/${drive[1].toLowerCase()}/${drive[2]}` : normalized;
}

function bashQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function bashAvailable(): boolean {
  return !spawnSync('bash', ['--version'], { stdio: 'ignore', timeout: 10_000 }).error;
}

function runBash(script: string, args: string[] = []) {
  return spawnSync('bash', [toBashPath(script), ...args], {
    cwd: path.dirname(script),
    encoding: 'utf8',
    timeout: 30_000,
  });
}

type BashResult = {
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
  stdout: string;
  stderr: string;
};
type BashRunner = (script: string, args: string[]) => BashResult;

function spawnErrorCode(result: BashResult): string | undefined {
  return (result.error as { code?: string } | undefined)?.code;
}

function isTimeoutKill(result: BashResult): boolean {
  return result.status === null && result.signal === 'SIGTERM' && spawnErrorCode(result) === 'ETIMEDOUT';
}

const BASH_SNIPPET_MAX = 200;

function clipBashText(value: string): string {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return '<empty>';
  return flat.length > BASH_SNIPPET_MAX ? `${flat.slice(0, BASH_SNIPPET_MAX)}…` : flat;
}

function formatBashFacts(result: BashResult, timedOutOnce: boolean): string {
  return `status=${String(result.status)} signal=${String(result.signal ?? 'none')} ` +
    `error=${spawnErrorCode(result) ?? 'none'} timeoutRetry=${timedOutOnce ? 'yes' : 'no'} ` +
    `stderr="${clipBashText(result.stderr)}" stdout="${clipBashText(result.stdout)}"`;
}

function runBashWithTimeoutRetry(
  script: string,
  args: string[],
  run: BashRunner = runBash,
): { result: BashResult; timedOutOnce: boolean } {
  const first = run(script, args);
  if (!isTimeoutKill(first)) return { result: first, timedOutOnce: false };
  return { result: run(script, args), timedOutOnce: true };
}

function cleanupTemp(tmp: string): void {
  // The stubbed scripts run under WSL bash, which creates files inside this
  // Windows temp dir that Win32 cannot always unlink (EPERM). Let WSL remove
  // what it owns first, then do a best-effort Win32 cleanup of the empty shell.
  spawnSync('bash', ['-c', `rm -rf -- '${toBashPath(tmp)}'`], { stdio: 'ignore', timeout: 10_000 });
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // A file still held by the WSL mount may resist Win32 deletion; leaving a
    // uniquely-named temp dir behind is preferable to failing an otherwise-green test.
  }
}

function withTemp<T>(fn: (tmp: string) => T): T {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsd-install-scripts-'));
  try {
    return fn(tmp);
  } finally {
    cleanupTemp(tmp);
  }
}

function makeRepo(tmp: string): string {
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packaging', 'systemd'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'deploy', 'nginx'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'deploy', 'certbot'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'workspaces'), { recursive: true });
  fs.copyFileSync(UNIT_TEMPLATE, path.join(repo, 'packaging', 'systemd', 'madar.service'));
  fs.copyFileSync(PORT_MANAGER_UNIT_TEMPLATE, path.join(repo, 'packaging', 'systemd', 'madar-port-manager.service'));
  fs.copyFileSync(RENEW_SERVICE, path.join(repo, 'packaging', 'systemd', 'certbot-renew.service'));
  fs.copyFileSync(RENEW_TIMER, path.join(repo, 'packaging', 'systemd', 'certbot-renew.timer'));
  fs.writeFileSync(path.join(repo, 'scripts', 'install.sh'), '#!/usr/bin/env bash\n');
  fs.writeFileSync(path.join(repo, 'scripts', 'check-prod-binding.sh'), '#!/usr/bin/env bash\n: > .prod-binding-checked\n');
  fs.writeFileSync(path.join(repo, 'deploy', 'nginx', 'madar.conf'), [
    'server {',
    '    listen 80;',
    '    server_name madar.example.com;',
    '    root /var/www/certbot;',
    '    listen 4097 ssl;',
    '    location / { proxy_pass http://127.0.0.1:3000; }',
    '}',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(repo, 'deploy', 'certbot', 'obtain.sh'), '#!/usr/bin/env bash\n: > "$MADAR_WEBROOT/obtain-ran"\n');
  fs.writeFileSync(path.join(repo, 'deploy', 'certbot', 'renew.sh'), '#!/usr/bin/env bash\nexit 0\n');
  fs.writeFileSync(path.join(repo, '.env.example'), '# test fixture only\nJWT_SECRET=\nMADAR_TEST_SENTINEL=keep-me\n');
  fs.writeFileSync(path.join(repo, 'docker-compose.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(repo, 'docker-compose.prod-tls.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(repo, 'workspaces', 'canary.txt'), 'canary\n');
  return repo;
}

function prodEnv(tmp: string): Record<string, string> {
  return {
    MADAR_WEBROOT: toBashPath(path.join(tmp, 'webroot')),
    MADAR_NGINX_CONF: toBashPath(path.join(tmp, 'nginx', 'madar.conf')),
    MADAR_CERTBOT_SERVICE_UNIT: toBashPath(path.join(tmp, 'certbot-renew.service')),
    MADAR_CERTBOT_TIMER_UNIT: toBashPath(path.join(tmp, 'certbot-renew.timer')),
  };
}

type StubOpts = {
  dirty?: boolean;
  stackRunning?: boolean;
  origin?: string;
  busyPort?: string;
  root?: boolean;
  detectedIp?: string;
  env?: Record<string, string>;
  statOutput?: string;
};

function stubPrelude(tmp: string, log: string, opts: StubOpts): string {
  const envLines = Object.entries(opts.env ?? {})
    .map(([key, value]) => `export ${key}=${bashQuote(value)}`)
    .join('\n');
  const uid = opts.root ? '0' : '1000';
  return [
    `XDG_RUNTIME_DIR=${bashQuote(toBashPath(tmp))}`,
    `TMPDIR=${bashQuote(toBashPath(tmp))}`,
    `STUB_LOG=${bashQuote(toBashPath(log))}`,
    `STUB_DIRTY=${opts.dirty ? '1' : '0'}`,
    `STUB_STACK_RUNNING=${opts.stackRunning === false ? '0' : '1'}`,
    `STUB_BUSY_PORT=${bashQuote(opts.busyPort ?? '')}`,
    `STUB_DETECTED_IP=${bashQuote(opts.detectedIp ?? '')}`,
    `STUB_STAT_OUTPUT=${bashQuote(opts.statOutput ?? '0 755')}`,
    `MADAR_SYSTEMD_PID1_DIR=${bashQuote(toBashPath(path.join(tmp, 'systemd-pid1')))}`,
    `MADAR_SYSTEMD_UNIT=${bashQuote(toBashPath(path.join(tmp, 'systemd-unit', 'madar.service')))}`,
    envLines,
    "stublog() { printf '%s\\n' \"$*\" >> \"$STUB_LOG\"; }",
    'git() {',
    '  stublog "git $*"',
    '  case "$*" in',
    `    *'config --get'*) printf '%s\\n' ${bashQuote(opts.origin ?? 'https://github.com/20057AMO/madar.git')} ;;`,
    "    *'status --porcelain'*) if [[ \"$STUB_DIRTY\" == '1' ]]; then printf '%s\\n' ' M src/file.ts'; fi ;;",
    '  esac',
    '}',
    'docker() {',
    '  stublog "docker $*"',
    '  case "$*" in',
    "    'compose version'*) ;;",
    "    'compose ps --status'*) if [[ \"$STUB_STACK_RUNNING\" == '1' ]]; then printf '%s\\n' 'app'; fi ;;",
    '  esac',
    '}',
    "curl() { stublog \"curl $*\"; printf '%s\\n' '{\"status\":\"ok\"}'; }",
    'systemctl() { stublog "systemctl $*"; }',
    `id() { stublog "id $*"; printf '%s\\n' '${uid}'; }`,
    'stat() {',
    '  stublog "stat $*"',
    '  printf \'%s\\n\' "$STUB_STAT_OUTPUT"',
    '}',
    'ip() {',
    '  stublog "ip $*"',
    '  if [[ -n "$STUB_DETECTED_IP" ]]; then',
    '    case "$*" in',
    '      "-4 -o route show default") printf "default via 192.0.2.1 dev eth0\\n" ;;',
    '      "-4 -o addr show dev eth0 scope global") printf "2: eth0 inet %s/24 brd 10.4.5.255 scope global eth0\\n" "$STUB_DETECTED_IP" ;;',
    '    esac',
    '  fi',
    '  return 0',
    '}',
    'nginx() { stublog "nginx $*"; return 0; }',
    'certbot() { stublog "certbot $*"; return 0; }',
    'bash() { stublog "bash $*"; command bash "$@"; }',
    'install() { stublog "install $*"; command install "$@"; }',
    'ss() {',
    '  stublog "ss $*"',
    '  if [[ -n "$STUB_BUSY_PORT" ]]; then',
    "    printf 'LISTEN 0 0 0.0.0.0:%s 0.0.0.0:*\\n' \"$STUB_BUSY_PORT\"",
    '  fi',
    '  return 0',
    '}',
    'lsof() { stublog "lsof $*"; return 1; }',
    'mktemp() {',
    '  local t="$1"',
    '  local out="${t%XXXXXX}stubbed.service"',
    '  : > "$out"',
    "  printf '%s\\n' \"$out\"",
    '}',
  ].filter(Boolean).join('\n') + '\n';
}

function runStubbed(script: string, args: string[], tmp: string, log: string, opts: StubOpts = {}) {
  fs.mkdirSync(path.join(tmp, 'systemd-pid1'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'systemd-unit'), { recursive: true });
  const combined = path.join(tmp, `with-stubs-${path.basename(script)}.sh`);
  fs.writeFileSync(combined, stubPrelude(tmp, log, opts) + fs.readFileSync(script, 'utf8'));
  return spawnSync('bash', [toBashPath(combined), ...args], {
    cwd: tmp,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

function logLines(log: string): string[] {
  return fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const COMPOSE_UP = /^docker compose\b.*\bup -d --build(?:\s|$)/;

function hasComposeUp(lines: string[]): boolean {
  return lines.some((line) => COMPOSE_UP.test(line));
}

describe('Madar install/uninstall scripts (offline)', () => {
  test('bash -n parses both shipped scripts', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    for (const script of [INSTALL, UNINSTALL]) {
      const result = spawnSync('bash', ['-n', toBashPath(script)], { encoding: 'utf8', timeout: 10_000 });
      assert.strictEqual(result.status, 0, `${script}: ${result.stderr}`);
    }
  });

  test('--help exits 0 and lists every documented flag', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    const install = runBash(INSTALL, ['--help']);
    assert.strictEqual(install.status, 0, install.stderr);
    for (const flag of ['--dir', '--branch', '--no-systemd', '--prod-tls', '--domain', '--email', '--lan-ip', '--help']) {
      assert.ok(install.stdout.includes(flag), `install --help is missing ${flag}`);
    }
    const uninstall = runBash(UNINSTALL, ['--help']);
    assert.strictEqual(uninstall.status, 0, uninstall.stderr);
    for (const flag of ['--dir', '--remove-data', '--help']) {
      assert.ok(uninstall.stdout.includes(flag), `uninstall --help is missing ${flag}`);
    }
  });

  test('an unknown flag fails with a clear error before any preflight', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    for (const script of [INSTALL, UNINSTALL]) {
      const { result, timedOutOnce } = runBashWithTimeoutRetry(script, ['--definitely-not-a-flag']);
      assert.strictEqual(
        result.status, 1,
        `${path.basename(script)}: ${formatBashFacts(result, timedOutOnce)}`,
      );
      assert.match(result.stderr, script === INSTALL ? /Unknown option/ : /خيار غير معروف/);
      assert.strictEqual(result.stdout, '');
    }
  });

  test('default install dir is derived from the script location, never $HOME/madar', () => {
    for (const src of [INSTALL_SRC, UNINSTALL_SRC]) {
      assert.ok(!src.includes('$HOME/madar'), 'the old HOME default survived');
      assert.match(src, /SCRIPT_DIR="\$\(cd -- "\$\(dirname -- "\$\{BASH_SOURCE\[0\]\}"\)" && pwd -P\)"/);
      assert.match(src, /REPO_DEFAULT="\$\(cd -- "\$SCRIPT_DIR\/\.\." && pwd -P\)"/);
      assert.match(src, /\$\{MADAR_DIR:-\$REPO_DEFAULT\}|looks_like_repo "\$REPO_DEFAULT"/);
      assert.match(src, /\$\{MADAR_DIR:-\$PWD\}|looks_like_repo "\$PWD"/);
    }
    assert.match(INSTALL_SRC, /require_repo_layout "\$DIR"/);
    assert.match(INSTALL_SRC, /docker-compose\.yml.*scripts\/install\.sh/);
    assert.match(UNINSTALL_SRC, /require_repo_layout "\$DIR"/);
    assert.match(UNINSTALL_SRC, /docker-compose\.yml.*scripts\/install\.sh/);
  });

  test('a fresh install renders a unit with the resolved absolute directory and no secrets or raw ports', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);

      const calls = logLines(log);
      assert.ok(calls.includes('docker compose -f docker-compose.yml up -d --build'), 'dev compose up was never called');
      assert.ok(calls.some((line) => COMPOSE_UP.test(line)), 'compose up was never called');
      assert.ok(calls.some((line) => line.startsWith('curl -fsS')), 'health probe was never called');
      assert.ok(calls.some((line) => line.startsWith('systemctl')) === false, 'non-root branch must not call systemctl directly');

      const unitFile = path.join(tmp, 'madar.service.stubbed.service');
      const unit = fs.readFileSync(unitFile, 'utf8');
      const working = /^WorkingDirectory=(.+)$/m.exec(unit);
      assert.ok(working, 'the rendered unit has no WorkingDirectory');
      assert.strictEqual(working[1], `"${toBashPath(repo)}"`);
      assert.match(working[1].replace(/^"|"$/g, ''), /^\//, `WorkingDirectory is not an absolute POSIX path: ${working[1]}`);
      assert.ok(!unit.includes('@MADAR_DIR@'), 'the template placeholder survived rendering');
      assert.doesNotMatch(unit, /JWT_SECRET|WSD_TRUSTED_PROXIES|WSD_TRUST_PROXY|8100|4096|secret|password/i);
      assert.match(unit, /^ExecStart=\/usr\/bin\/docker compose up -d$/m);
      assert.match(unit, /^ExecStop=\/usr\/bin\/docker compose down$/m);
      assert.ok(!unit.includes('--build'), 'the oneshot unit must not rebuild on every boot');
    });
  });

  test('an unsafe systemd install directory is refused before compose or unit rendering', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    const cases = [
      { label: 'non-root owner', statOutput: '1000 755', detail: /uid=1000, mode=755/ },
      { label: 'group-writable mode', statOutput: '0 777', detail: /uid=0, mode=777/ },
    ];
    for (const c of cases) {
      withTemp((tmp) => {
        const repo = makeRepo(tmp);
        const log = path.join(tmp, 'stub.log');
        fs.writeFileSync(log, '');
        const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, { statOutput: c.statOutput });
        assert.strictEqual(result.status, 1, `${c.label}: ${result.stdout}`);
        assert.match(result.stderr, /Unsafe path for a systemd unit running as root/, c.label);
        assert.match(result.stderr, c.detail, c.label);
        assert.match(result.stderr, /Refused to install\/enable the systemd unit because the install path is unsafe\./, c.label);
        const calls = logLines(log);
        assert.ok(calls.some((line) => line.startsWith('stat -c %u %a ')), `${c.label}: the directory guard was never reached`);
        assert.ok(!hasComposeUp(calls), `${c.label}: compose ran despite the unsafe directory`);
        assert.ok(!fs.existsSync(path.join(tmp, 'madar.service.stubbed.service')), `${c.label}: a unit was rendered`);
        assert.ok(!fs.existsSync(path.join(repo, '.env')), `${c.label}: .env was created`);
      });
    }
  });

  test('repeat installs preserve .env byte-for-byte and the script never assigns JWT_SECRET', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      const envFile = path.join(repo, '.env');
      fs.writeFileSync(log, '');

      const first = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(first.status, 0, `${first.stderr}\n${first.stdout}`);
      assert.ok(fs.existsSync(envFile), 'install did not create .env from .env.example');
      assert.match(fs.readFileSync(envFile, 'utf8'), /MADAR_TEST_SENTINEL=keep-me/);
      const before = sha256(envFile);

      fs.writeFileSync(log, '');
      const second = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(second.status, 0, `${second.stderr}\n${second.stdout}`);
      assert.match(second.stdout, /\.env already exists; it was not modified\./);
      assert.strictEqual(sha256(envFile), before, 'a repeat install rewrote .env');
      assert.match(fs.readFileSync(envFile, 'utf8'), /MADAR_TEST_SENTINEL=keep-me/);

      assert.doesNotMatch(INSTALL_SRC, /(?:^|[^\w.])JWT_SECRET\s*=/);
      assert.match(INSTALL_SRC, /env_has_trusted_proxy_assignment\(\)\s*\{\s*local file="\$1"/);
      assert.ok(INSTALL_SRC.includes("grep -Eq '^[[:space:]]*(export[[:space:]]+)?(WSD_TRUSTED_PROXIES|WSD_TRUST_PROXY)[[:space:]]*=' \"$file\""));
      assert.match(INSTALL_SRC, /if \(\( PROD_TLS \)\) && env_has_trusted_proxy_assignment "\$PWD\/\.env"; then/);
      assert.match(INSTALL_SRC, /Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in \.env/);
      assert.doesNotMatch(INSTALL_SRC, /^[[:space:]]*(?:export[[:space:]]+)?(?:WSD_TRUSTED_PROXIES|WSD_TRUST_PROXY)[[:space:]]*=/m);
    });
  });

  test('a dirty worktree is refused before any compose, health probe or .env write', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, { dirty: true });
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /uncommitted changes/);
      assert.match(result.stderr, /no Compose command was executed/);

      const calls = logLines(log);
      assert.ok(calls.some((line) => line.includes('status --porcelain')), 'the dirty-check stub was not reached');
      assert.ok(!calls.some((line) => COMPOSE_UP.test(line)), calls.join('\n'));
      assert.ok(!calls.some((line) => line.startsWith('curl')), calls.join('\n'));
      assert.ok(!fs.existsSync(path.join(repo, '.env')), 'a refused update still created .env');
    });
  });

  test('--no-systemd installs Madar now and never renders a boot unit', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(INSTALL, ['--no-systemd', '--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.match(result.stdout, /--no-systemd/);
      assert.ok(!fs.existsSync(path.join(tmp, 'madar.service.stubbed.service')), 'a unit was rendered despite --no-systemd');
      assert.ok(!logLines(log).some((line) => line.startsWith('systemctl')), 'non-root branch must not call systemctl directly');
    });
  });

  test('missing real systemd is warned about and skips only the boot unit', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, {
        env: { MADAR_SYSTEMD_PID1_DIR: toBashPath(path.join(tmp, 'no-systemd-here')) },
      });
      assert.strictEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.match(result.stderr, /systemd was not detected as PID 1/);
      assert.ok(hasComposeUp(logLines(log)), 'Madar itself was not installed');
      assert.ok(!fs.existsSync(path.join(tmp, 'madar.service.stubbed.service')), 'a boot unit was installed without systemd');
    });
  });

  test('the shipped unit has no restart directives and is hardened for a root-run service', () => {
    assert.doesNotMatch(UNIT_SRC, /^Restart=/m);
    assert.doesNotMatch(UNIT_SRC, /^RestartSec=/m);
    assert.match(UNIT_SRC, /^NoNewPrivileges=true$/m);
    assert.doesNotMatch(UNIT_SRC, /EnvironmentFile|JWT_SECRET|WSD_TRUSTED_PROXIES|WSD_TRUST_PROXY|8100|4096/i);
  });

  test('canonical origin spellings are all accepted without echoing the raw remote', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    const origins = [
      'https://github.com/20057AMO/madar.git',
      'https://github.com/20057AMO/madar',
      'http://github.com/20057AMO/madar/',
      'git@github.com:20057AMO/madar.git',
      'github.com/20057AMO/madar',
    ];
    for (const origin of origins) {
      withTemp((tmp) => {
        const repo = makeRepo(tmp);
        const log = path.join(tmp, 'stub.log');
        fs.writeFileSync(log, '');
        const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, { origin });
        assert.strictEqual(result.status, 0, `${origin}: ${result.stderr}\n${result.stdout}`);
      });
    }
  });

  test('a foreign origin is refused before compose and the raw URL is never printed', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const hostile = 'https://evil.example/attacker/madar.git';
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, { origin: hostile });
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /not the official 20057AMO\/madar repository/);
      assert.ok(!result.stderr.includes('evil.example'), 'raw remote URL leaked into the refusal');
      assert.ok(!hasComposeUp(logLines(log)), 'compose ran before the origin check');
    });
  });

  test('control characters in --dir or MADAR_DIR are refused before any work', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const bad = `${toBashPath(repo)}\nrm -rf /`;
      const viaArg = runStubbed(INSTALL, ['--dir', bad], tmp, log);
      assert.strictEqual(viaArg.status, 1, viaArg.stdout);
      assert.match(viaArg.stderr, /control characters/);
      assert.strictEqual(logLines(log).length, 0, 'a control-char path reached the stubs');

      fs.writeFileSync(log, '');
      const viaEnv = runStubbed(INSTALL, [], tmp, log, { env: { MADAR_DIR: bad } });
      assert.strictEqual(viaEnv.status, 1, viaEnv.stdout);
      assert.match(viaEnv.stderr, /control characters/);
      assert.strictEqual(logLines(log).length, 0, 'a control-char MADAR_DIR reached the stubs');
    });
  });

  test('install refuses a systemd unit pointing at another Madar install before compose', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      fs.mkdirSync(path.join(tmp, 'systemd-unit'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'systemd-unit', 'madar.service'), '[Service]\nWorkingDirectory=/some/other/madar\n');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /only one Madar installation is allowed per host|a different install path/);
      assert.ok(!hasComposeUp(logLines(log)), 'compose ran despite the collision');
    });
  });

  test('uninstall refuses to delete a systemd unit pointing at another Madar install', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      fs.mkdirSync(path.join(tmp, 'systemd-unit'), { recursive: true });
      const unitPath = path.join(tmp, 'systemd-unit', 'madar.service');
      const unit = '[Service]\nWorkingDirectory=/some/other/madar\n';
      fs.writeFileSync(unitPath, unit);
      const result = runStubbed(UNINSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /لن تُحذف وحدة تخص تثبيتًا آخر/);
      assert.strictEqual(fs.readFileSync(unitPath, 'utf8'), unit);
      assert.ok(!logLines(log).some((line) => line.startsWith('docker')), 'compose ran despite the collision');
    });
  });

  test('a .env directory is rejected clearly instead of being overwritten', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      fs.mkdirSync(path.join(repo, '.env'));
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /is not a regular file/);
      assert.ok(!hasComposeUp(logLines(log)), 'compose ran with a .env directory');
    });
  });

  test('a dangling .env symlink is rejected before writing through the link', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const envPath = path.join(repo, '.env');
      const target = path.join(tmp, 'outside.env');
      try {
        fs.symlinkSync(target, envPath, 'file');
      } catch (err) {
        t.skip(`symlink creation is not permitted on this host: ${(err as Error).message}`);
        return;
      }
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /is not a regular file/);
      assert.ok(fs.lstatSync(envPath).isSymbolicLink(), 'the guard replaced the symlink');
      assert.ok(!fs.existsSync(target), 'the guard wrote through the dangling symlink');
      assert.ok(!hasComposeUp(logLines(log)), 'compose ran with a dangling .env symlink');
      assert.ok(!fs.existsSync(path.join(tmp, 'madar.service.stubbed.service')), 'the boot unit was rendered despite the guard');
    });
  });

  test('port preflight reads the effective WSD_EMBED_PROXY_PORT from .env', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      fs.writeFileSync(path.join(repo, '.env'), 'WSD_EMBED_PROXY_PORT=4321 # custom\n');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, {
        stackRunning: false,
        busyPort: '4321',
      });
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /Port 4321 is already in use/);
      assert.ok(!hasComposeUp(logLines(log)), 'compose ran on a busy effective port');
    });
  });

  test('port preflight uses WSD_PORT for the dashboard host binding', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      fs.writeFileSync(path.join(repo, '.env'), 'WSD_PORT=8080 # custom\nWSD_EMBED_PROXY_PORT=4097\n');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, {
        stackRunning: false,
        busyPort: '8080',
      });
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /Port 8080 is already in use/);
      assert.ok(!hasComposeUp(logLines(log)), 'compose ran on a busy dashboard host port');
    });
  });

  test('port preflight falls back to 4097 when .env has no embed port', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      fs.writeFileSync(path.join(repo, '.env'), 'MADAR_TEST_SENTINEL=keep-me\n');
      const result = runStubbed(INSTALL, ['--dir', toBashPath(repo)], tmp, log, {
        stackRunning: false,
        busyPort: '4097',
      });
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /Port 4097 is already in use/);
    });
  });

  test('health polling enforces the 120s deadline and clamps each curl timeout', () => {
    assert.match(INSTALL_SRC, /SECONDS \+ 120/);
    assert.match(INSTALL_SRC, /remaining=\$\(\( deadline - SECONDS \)\)/);
    assert.match(INSTALL_SRC, /\(\( remaining > 0 \)\) \|\| return 1/);
    assert.match(INSTALL_SRC, /--max-time "\$timeout"/);
    assert.match(INSTALL_SRC, /\(\( SECONDS < deadline \)\) \|\| return 1/);
  });

  test('temp unit and prod files are registered for cleanup and installed with 0644', () => {
    assert.match(INSTALL_SRC, /TEMP_FILES=\(\)/);
    assert.match(INSTALL_SRC, /cleanup\(\)\s*\{[\s\S]*?for file in "\$\{TEMP_FILES\[@\]\}"/);
    assert.match(INSTALL_SRC, /trap cleanup EXIT/);
    assert.match(INSTALL_SRC, /mktemp "\$\{XDG_RUNTIME_DIR:-\$\{TMPDIR:-\/tmp\}\}\/madar\.service\.XXXXXX"/);
    assert.match(INSTALL_SRC, /TEMP_FILES\+=\("\$unit_tmp"\)/);
    assert.match(INSTALL_SRC, /install -m 0644 "\$unit_tmp" "\$SYSTEMD_UNIT"/);
    assert.match(INSTALL_SRC, /TEMP_FILES\+=\("\$bootstrap_conf" "\$final_conf"\)/);
    assert.match(INSTALL_SRC, /TEMP_FILES\+=\("\$renew_service_tmp" "\$renew_timer_tmp"\)/);
    assert.match(INSTALL_SRC, /install -m 0644 "\$renew_service_tmp" "\$CERTBOT_SERVICE_UNIT"/);
    assert.match(INSTALL_SRC, /install -m 0644 "\$renew_timer_tmp" "\$CERTBOT_TIMER_UNIT"/);
    assert.match(INSTALL_SRC, /trap - EXIT/);
    assert.doesNotMatch(INSTALL_SRC, /trap 'rm -f "\$unit_tmp"' EXIT/);
  });

  test('prod overlay pins the app to loopback and trusts explicit proxy sources', () => {
    assert.match(PROD_OVERLAY_SRC, /ports:\s*!override/);
    for (const bind of ['"127.0.0.1:${WSD_PORT:-3000}:3000"', '"127.0.0.1:4097:4097"']) {
      assert.ok(PROD_OVERLAY_SRC.includes(bind), `prod overlay lost the loopback bind ${bind}`);
    }
    assert.doesNotMatch(PROD_OVERLAY_SRC, /"0\.0\.0\.0:/);
    assert.match(PROD_OVERLAY_SRC, /WSD_TRUSTED_PROXIES:\s*"loopback,uniquelocal"/);
    assert.doesNotMatch(PROD_OVERLAY_SRC, /WSD_TRUST_PROXY:/);
    assert.match(PROD_OVERLAY_SRC, /WSD_EMBED_PROXY_PORT:\s*"4097"/);
    assert.match(PROD_OVERLAY_SRC, /WSD_EMBEDDED_PUBLISH_HOST:\s*"127\.0\.0\.1"/);
    assert.match(PROD_OVERLAY_SRC, /restart:\s*unless-stopped/);
    assert.match(PROD_OVERLAY_SRC, /max-size:\s*"10m"/);
    assert.match(PROD_OVERLAY_SRC, /healthcheck:/);
  });

  test('nginx template logs sanitized URIs and proxies both TLS surfaces', () => {
    assert.match(NGINX_CONF_SRC, /log_format\s+madar_safe\s+'[^']*"\$uri"[^']*'/);
    assert.doesNotMatch(NGINX_CONF_SRC, /\$request_uri/);
    assert.match(NGINX_CONF_SRC, /client_max_body_size 256m;/);
    assert.match(NGINX_CONF_SRC, /location \/\.well-known\/acme-challenge\//);
    assert.match(NGINX_CONF_SRC, /proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    assert.match(NGINX_CONF_SRC, /proxy_pass http:\/\/127\.0\.0\.1:4097;/);
    assert.match(NGINX_CONF_SRC, /proxy_set_header X-Forwarded-Proto https;/);
    assert.match(NGINX_CONF_SRC, /proxy_set_header Upgrade \$http_upgrade;/);
  });

  test('prod binding guard rejects every drift from loopback-only binds and missing or wildcard trust', () => {
    for (const guard of [
      'BAD_HOST', 'INCOMPLETE_BINDING', 'TARGET_MISMATCH', 'UNEXPECTED_PORT',
      'BINDING_COUNT', 'PORT_SET', 'WSD_TRUSTED_PROXIES', 'WILDCARD_TRUSTED_PROXY',
      'RUNTIME_BINDING_COUNT', 'RUNTIME_PORT_SET', 'WSD_PORT_MISMATCH', 'DASHBOARD_PUBLISH_MISMATCH',
    ]) {
      assert.ok(PROD_BINDING_SRC.includes(guard), `binding guard lost the ${guard} check`);
    }
    assert.match(PROD_BINDING_SRC, /in_env && \/WSD_TRUSTED_PROXIES:\//);
    assert.match(PROD_BINDING_SRC, /in_env && \/WSD_TRUST_PROXY:\//);
    assert.match(PROD_BINDING_SRC, /if \(has_trusted\) \{[\s\S]*?WSD_TRUSTED_PROXIES empty/);
    assert.match(PROD_BINDING_SRC, /legacy == "1" \|\| legacy == "true"/);
    assert.match(PROD_BINDING_SRC, /DEPRECATED WSD_TRUST_PROXY=%s; use WSD_TRUSTED_PROXIES in the prod overlay/);
    assert.match(PROD_BINDING_SRC, /function valueAfterColon\(s\)[\s\S]*?return unquote\(v\)/);
    assert.match(PROD_BINDING_SRC, /in_ports && \/host_ip:\/ \{ host = valueAfterColon\(\$0\) \}/);
    assert.match(PROD_BINDING_SRC, /tolower\(trusted\) ~ \/\\\/0\$\//);
    assert.match(PROD_BINDING_SRC, /ok: app dashboard port %s and proxy port 4097 are bound to 127\.0\.0\.1 and WSD_TRUSTED_PROXIES is configured/);
    assert.match(PROD_BINDING_SRC, /dashboard_port >= 1024 && dashboard_port <= 65535/);
    assert.match(PROD_BINDING_SRC, /exit 1/);
  });

  test('binding guard accepts explicit trust and the legacy alias but rejects wildcard or missing trust', (t) => {
    const program = /if ! report=\$\(printf '%s\\n' "\$cfg" \| awk -v dashboard_port="\$dashboard_port" '\n([\s\S]*?)\n'\); then/.exec(PROD_BINDING_SRC)?.[1];
    assert.ok(program, 'could not extract the binding guard awk program');
    if (spawnSync('awk', ['--version'], { stdio: 'ignore' }).error) {
      t.skip('awk is not available on this host');
      return;
    }
    const composeConfig = (envLines: string[], dashboardPort = '3000', publishedDashboardPort = dashboardPort) => [
      'services:',
      '  app:',
      '    environment:',
      `      WSD_PORT: "${dashboardPort}"`,
      ...envLines.map((line) => `      ${line}`),
      '    ports:',
      '      - host_ip: "127.0.0.1"',
      `        published: "${publishedDashboardPort}"`,
      '        target: "3000"',
      '      - host_ip: "127.0.0.1"',
      '        published: "4097"',
      '        target: "4097"',
      '',
    ].join('\n');
    const runGuard = (envLines: string[], dashboardPort = '3000', publishedDashboardPort = dashboardPort) => {
      let result: ReturnType<typeof spawnSync> | undefined;
      withTemp((tmp) => {
        const cfgFile = path.join(tmp, 'compose-config.yml');
        fs.writeFileSync(cfgFile, composeConfig(envLines, dashboardPort, publishedDashboardPort));
        result = spawnSync('awk', ['-v', `dashboard_port=${dashboardPort}`, program, toBashPath(cfgFile)], { encoding: 'utf8', timeout: 10_000 });
      });
      return result!;
    };

    const explicit = runGuard(['WSD_TRUSTED_PROXIES: "loopback,uniquelocal"', 'WSD_EMBED_PROXY_PORT: "4097"']);
    assert.strictEqual(explicit.status, 0, explicit.stderr || explicit.stdout);
    assert.strictEqual(explicit.stdout.trim(), '');

    const canonicalWins = runGuard([
      'WSD_TRUSTED_PROXIES: "loopback"',
      'WSD_TRUST_PROXY: "1"',
      'WSD_EMBED_PROXY_PORT: "4097"',
    ]);
    assert.strictEqual(canonicalWins.status, 0, canonicalWins.stderr || canonicalWins.stdout);
    assert.strictEqual(canonicalWins.stdout.trim(), '');

    const emptyCanonical = runGuard([
      'WSD_TRUSTED_PROXIES: ""',
      'WSD_TRUST_PROXY: "1"',
      'WSD_EMBED_PROXY_PORT: "4097"',
    ]);
    assert.strictEqual(emptyCanonical.status, 1);
    assert.match(emptyCanonical.stdout, /WSD_TRUSTED_PROXIES empty/);

    const wildcard = runGuard(['WSD_TRUSTED_PROXIES: "0.0.0.0/0"', 'WSD_EMBED_PROXY_PORT: "4097"']);
    assert.strictEqual(wildcard.status, 1);
    assert.match(wildcard.stdout, /WILDCARD_TRUSTED_PROXY/);

    const legacy = runGuard(['WSD_TRUST_PROXY: "1"', 'WSD_EMBED_PROXY_PORT: "4097"']);
    assert.strictEqual(legacy.status, 0, legacy.stderr || legacy.stdout);
    assert.match(legacy.stdout, /DEPRECATED WSD_TRUST_PROXY=1; use WSD_TRUSTED_PROXIES in the prod overlay/);

    const missing = runGuard(['WSD_EMBED_PROXY_PORT: "4097"']);
    assert.strictEqual(missing.status, 1);
    assert.match(missing.stdout, /WSD_TRUSTED_PROXIES missing/);

    const customDashboardPort = runGuard([
      'WSD_TRUSTED_PROXIES: "loopback,uniquelocal"',
      'WSD_EMBED_PROXY_PORT: "4097"',
    ], '8080');
    assert.strictEqual(customDashboardPort.status, 0, customDashboardPort.stderr || customDashboardPort.stdout);

    const mismatchedDashboardPort = runGuard([
      'WSD_TRUSTED_PROXIES: "loopback,uniquelocal"',
      'WSD_EMBED_PROXY_PORT: "4097"',
    ], '8080', '3000');
    assert.strictEqual(mismatchedDashboardPort.status, 1);
    assert.match(mismatchedDashboardPort.stdout, /DASHBOARD_PUBLISH_MISMATCH 3000 8080/);
  });

  test('certbot renewal unit runs through /bin/sh and the timer is persistent', () => {
    assert.match(RENEW_SERVICE_SRC, /^ExecStart=\/bin\/sh "@MADAR_DIR@\/deploy\/certbot\/renew\.sh"$/m);
    assert.doesNotMatch(RENEW_SERVICE_SRC, /ExecStart=.*\.\/deploy\/certbot\/renew\.sh/);
    assert.match(RENEW_SERVICE_SRC, /NoNewPrivileges=true/);
    assert.match(RENEW_TIMER_SRC, /^OnCalendar=/m);
    assert.match(RENEW_TIMER_SRC, /^Persistent=true$/m);
    assert.match(RENEW_TIMER_SRC, /^Unit=certbot-renew\.service$/m);
  });

  test('systemd template keeps dev and prod commands mutually exclusive and renders each branch', () => {
    assert.match(UNIT_SRC, /@DEV_ONLY@ExecStart=\/usr\/bin\/docker compose up -d$/m);
    assert.match(UNIT_SRC, /@PROD_TLS@ExecStart=\/usr\/bin\/docker compose -f docker-compose\.yml -f docker-compose\.prod-tls\.yml up -d --remove-orphans$/m);
    assert.match(UNIT_SRC, /@PROD_TLS@ExecStartPre=.*check-prod-binding\.sh/m);
    assert.match(INSTALL_SRC, /\[\[ "\$line" == @DEV_ONLY@\* \]\] && continue/);
    assert.match(INSTALL_SRC, /\[\[ "\$line" == @PROD_TLS@\* \]\] && line="\$\{line#@PROD_TLS@\}"/);
    assert.match(INSTALL_SRC, /\[\[ "\$line" == @PROD_TLS@\* \]\] && continue/);
    assert.match(INSTALL_SRC, /\[\[ "\$line" == @DEV_ONLY@\* \]\] && line="\$\{line#@DEV_ONLY@\}"/);
    assert.match(INSTALL_SRC, /systemctl enable --now certbot-renew\.timer/);
  });

  test('--prod-tls installs the TLS stack end to end without touching the dev surface', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      fs.writeFileSync(path.join(repo, '.env'), 'WSD_PORT=8080\n');
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(
        INSTALL,
        ['--dir', toBashPath(repo), '--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '203.0.113.10'],
        tmp,
        log,
        { root: true, env: { ...prodEnv(tmp), WSD_PORT: '8081' } },
      );
      assert.strictEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);

      const calls = logLines(log);
      const prodUp = 'docker compose -f docker-compose.yml -f docker-compose.prod-tls.yml up -d --build --remove-orphans';
      const devUp = 'docker compose -f docker-compose.yml up -d --build';
      const configCheck = 'docker compose -f docker-compose.yml -f docker-compose.prod-tls.yml config --quiet';
      assert.ok(calls.includes(prodUp), `prod compose up was never called:\n${calls.join('\n')}`);
      assert.strictEqual(calls.filter((line) => COMPOSE_UP.test(line)).length, 1, 'more than one compose up ran');
      assert.ok(!calls.includes(devUp), 'the dev compose up ran in prod mode');
      assert.ok(calls.indexOf(configCheck) >= 0 && calls.indexOf(configCheck) < calls.indexOf(prodUp), 'prod compose config did not precede up');
      assert.ok(calls.includes('bash deploy/certbot/obtain.sh'), 'certificate acquisition never ran');
      assert.strictEqual(calls.filter((line) => line === 'nginx -t').length, 2, 'both nginx config checks must run');
      assert.ok(calls.includes('systemctl enable --now certbot-renew.timer'), 'renewal timer was not enabled');
      assert.ok(
        calls.includes(`bash scripts/check-prod-binding.sh --dir ${toBashPath(repo)} --check-running`),
        'the running binding guard was not invoked',
      );
      assert.ok(fs.existsSync(path.join(tmp, 'webroot', 'obtain-ran')), 'obtain.sh did not run');
      assert.ok(fs.existsSync(path.join(repo, '.prod-binding-checked')), 'the binding guard did not run');

      const unit = fs.readFileSync(path.join(tmp, 'systemd-unit', 'madar.service'), 'utf8');
      assert.match(unit, /^ExecStart=\/usr\/bin\/docker compose -f docker-compose\.yml -f docker-compose\.prod-tls\.yml up -d --remove-orphans$/m);
      assert.doesNotMatch(unit, /^ExecStart=\/usr\/bin\/docker compose up -d$/m);
      assert.match(unit, /^ExecStartPre=.*check-prod-binding\.sh/m);
      assert.doesNotMatch(unit, /@MADAR_/);

      const renew = fs.readFileSync(path.join(tmp, 'certbot-renew.service'), 'utf8');
      assert.match(renew, /^Environment=MADAR_DOMAIN=madar\.example\.test$/m);
      assert.match(renew, /^Environment=MADAR_EMAIL=admin@madar\.example\.test$/m);
      assert.ok(renew.includes(`Environment=MADAR_WEBROOT=${toBashPath(path.join(tmp, 'webroot'))}`));
      assert.ok(renew.includes(`Environment=MADAR_NGINX_CONF=${toBashPath(path.join(tmp, 'nginx', 'madar.conf'))}`));
      assert.doesNotMatch(renew, /@MADAR_/);
      const timer = fs.readFileSync(path.join(tmp, 'certbot-renew.timer'), 'utf8');
      assert.match(timer, /^Persistent=true$/m);

      const finalConf = fs.readFileSync(path.join(tmp, 'nginx', 'madar.conf'), 'utf8');
      assert.match(finalConf, /server_name madar\.example\.test;/);
      assert.ok(finalConf.includes('listen 203.0.113.10:4097 ssl;'));
      assert.ok(finalConf.includes('proxy_pass http://127.0.0.1:8081;'));
      assert.ok(!finalConf.includes('proxy_pass http://127.0.0.1:3000;'));
      assert.ok(finalConf.includes(`root ${toBashPath(path.join(tmp, 'webroot'))};`));
      assert.doesNotMatch(finalConf, /madar\.example\.com/);

      assert.match(result.stdout, /Dashboard: https:\/\/madar\.example\.test/);
      assert.match(result.stdout, /https:\/\/madar\.example\.test:4097/);
      assert.ok(result.stdout.includes('203.0.113.10:4097'), 'the public TLS port was not reported');
      assert.ok(result.stdout.includes('http://127.0.0.1:8081/api/health'), 'health polling ignored the effective WSD_PORT');
    });
  });

  test('public IPv4 addresses outside RFC1918 are accepted on the :4097 TLS listener', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    for (const ip of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '223.255.255.1', '100.65.0.1']) {
      withTemp((tmp) => {
        const repo = makeRepo(tmp);
        const log = path.join(tmp, 'stub.log');
        fs.writeFileSync(log, '');
        const result = runStubbed(
          INSTALL,
          ['--dir', toBashPath(repo), '--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', ip],
          tmp,
          log,
          { root: true, env: prodEnv(tmp) },
        );
        assert.strictEqual(result.status, 0, `${ip}: ${result.stderr}\n${result.stdout}`);
        const finalConf = fs.readFileSync(path.join(tmp, 'nginx', 'madar.conf'), 'utf8');
        assert.ok(finalConf.includes(`listen ${ip}:4097 ssl;`), `${ip}: the nginx listener was not rewritten`);
        assert.ok(result.stdout.includes(`${ip}:4097`), `${ip}: the public TLS port was not reported`);
      });
    }
  });

  test('unsafe prod-TLS inputs are refused before compose or certificate side effects', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    const valid = ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '203.0.113.10'];
    const cases = [
      { label: 'missing domain', args: ['--prod-tls', '--email', 'admin@madar.example.test', '--lan-ip', '203.0.113.10'], error: /The --domain value is invalid/ },
      { label: 'placeholder domain', args: ['--prod-tls', '--domain', 'madar.example.com', '--email', 'admin@madar.example.test', '--lan-ip', '203.0.113.10'], error: /The --domain value is invalid/ },
      { label: 'placeholder email', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.com', '--lan-ip', '203.0.113.10'], error: /The --email value is invalid/ },
      { label: 'loopback LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '127.0.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'zero-network LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '0.0.0.0'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'RFC1918 10/8 LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '10.0.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'leading-zero RFC1918 10/8 LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '010.0.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'RFC1918 172.16/12 lower edge LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '172.16.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'RFC1918 172.16/12 upper edge LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '172.31.255.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'leading-zero RFC1918 172.16/12 lower edge LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '172.016.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'leading-zero RFC1918 172.16/12 upper edge LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '172.031.255.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'RFC1918 192.168/16 LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '192.168.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'leading-zero RFC1918 192.168/16 LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '192.168.001.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'link-local LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '169.254.1.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'CGNAT LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '100.64.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'multicast LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '224.0.0.1'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'out-of-range octet LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '1.2.3.256'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'three-octet LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '10.0.0'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'five-octet LAN IP', args: ['--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '1.2.3.4.5'], error: /Could not determine a valid public IPv4 address/ },
      { label: 'explicit trusted proxies in .env', args: valid, envFile: 'WSD_TRUSTED_PROXIES=loopback\n', error: /Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in \.env/ },
      { label: 'empty trusted proxies in .env', args: valid, envFile: 'WSD_TRUSTED_PROXIES=\n', error: /Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in \.env/ },
      { label: 'legacy trusted proxy alias in .env', args: valid, envFile: 'WSD_TRUST_PROXY=1\n', error: /Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in \.env/ },
      { label: 'disabled legacy trusted proxy alias in .env', args: valid, envFile: 'WSD_TRUST_PROXY=0\n', error: /Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in \.env/ },
      { label: 'non-root', args: valid, root: false, error: /requires root privileges/ },
      { label: '--no-systemd', args: [...valid, '--no-systemd'], error: /--prod-tls mode requires systemd/ },
    ];
    for (const c of cases) {
      withTemp((tmp) => {
        const repo = makeRepo(tmp);
        if (c.envFile) fs.writeFileSync(path.join(repo, '.env'), c.envFile);
        const log = path.join(tmp, 'stub.log');
        fs.writeFileSync(log, '');
        const result = runStubbed(INSTALL, ['--dir', toBashPath(repo), ...c.args], tmp, log, {
          root: c.root ?? true,
          env: prodEnv(tmp),
        });
        assert.strictEqual(result.status, 1, `${c.label}: ${result.stdout}`);
        assert.match(result.stderr, c.error, c.label);
        assert.ok(!hasComposeUp(logLines(log)), `${c.label}: compose up ran before the refusal`);
        assert.ok(!fs.existsSync(path.join(tmp, 'webroot', 'obtain-ran')), `${c.label}: a certificate was obtained`);
        assert.ok(!fs.existsSync(path.join(repo, '.prod-binding-checked')), `${c.label}: the binding guard ran`);
      });
    }
  });

  test('prod-TLS install ignores commented trust assignments in .env', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const envFile = path.join(repo, '.env');
      const envBody = '# WSD_TRUSTED_PROXIES=loopback\n# WSD_TRUST_PROXY=1\nMADAR_TEST_SENTINEL=keep-me\n';
      fs.writeFileSync(envFile, envBody);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(
        INSTALL,
        ['--dir', toBashPath(repo), '--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test', '--lan-ip', '203.0.113.10'],
        tmp,
        log,
        { root: true, env: prodEnv(tmp) },
      );
      assert.strictEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.doesNotMatch(result.stderr, /Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in \.env/);
      assert.strictEqual(fs.readFileSync(envFile, 'utf8'), envBody, 'a successful install rewrote .env');
    });
  });

  test('auto-detected private RFC1918 address is rejected before provisioning', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(
        INSTALL,
        ['--dir', toBashPath(repo), '--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test'],
        tmp,
        log,
        { root: true, detectedIp: '10.4.5.6', env: { ...prodEnv(tmp), MADAR_LAN_IP: '' } },
      );
      assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
      assert.match(result.stderr, /Could not determine a valid public IPv4 address/);
      const calls = logLines(log);
      assert.ok(calls.includes('ip -4 -o route show default'), calls.join('\n'));
      assert.ok(calls.includes('ip -4 -o addr show dev eth0 scope global'), calls.join('\n'));
      assert.ok(!hasComposeUp(calls), 'compose up ran before the refusal');
      assert.ok(!fs.existsSync(path.join(tmp, 'webroot', 'obtain-ran')), 'a certificate was obtained');
      assert.ok(!fs.existsSync(path.join(repo, '.prod-binding-checked')), 'the binding guard ran');
    });
  });

  test('auto-detected public IPv4 address is used on the :4097 TLS listener', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(
        INSTALL,
        ['--dir', toBashPath(repo), '--prod-tls', '--domain', 'madar.example.test', '--email', 'admin@madar.example.test'],
        tmp,
        log,
        { root: true, detectedIp: '203.0.113.10', env: { ...prodEnv(tmp), MADAR_LAN_IP: '' } },
      );
      assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.doesNotMatch(result.stderr, /Could not determine a valid public IPv4 address/);
      const calls = logLines(log);
      assert.ok(calls.includes('ip -4 -o route show default'), calls.join('\n'));
      assert.ok(calls.includes('ip -4 -o addr show dev eth0 scope global'), calls.join('\n'));
      const finalConf = fs.readFileSync(path.join(tmp, 'nginx', 'madar.conf'), 'utf8');
      assert.ok(finalConf.includes('listen 203.0.113.10:4097 ssl;'), finalConf);
      assert.ok(result.stdout.includes('203.0.113.10:4097'), `${result.stderr}\n${result.stdout}`);
    });
  });

  test('default uninstall keeps volumes, compose file and workspaces untouched', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const envFile = path.join(repo, '.env');
      fs.writeFileSync(envFile, 'JWT_SECRET=\nMADAR_TEST_SENTINEL=keep-me\n');

      const result = runStubbed(UNINSTALL, ['--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 0, `${result.stderr}\n${result.stdout}`);
      assert.match(result.stdout, /الاحتفاظ بالبيانات/);
      assert.match(result.stdout, /لم تُلمس/);
      assert.match(result.stdout, /لم تُحذف/);

      const calls = logLines(log);
      assert.ok(calls.includes('docker compose down'), calls.join('\n'));
      assert.ok(!calls.includes('docker compose down -v'), calls.join('\n'));
      assert.ok(!calls.some((line) => line.startsWith('systemctl')), 'non-root branch must not call systemctl directly');
      assert.ok(fs.existsSync(envFile), 'uninstall removed .env');
      assert.ok(fs.existsSync(path.join(repo, 'docker-compose.yml')), 'uninstall removed compose file');
      assert.match(fs.readFileSync(path.join(repo, 'workspaces', 'canary.txt'), 'utf8'), /canary/);
    });
  });

  test('--remove-data refuses without a TTY before any unit or compose operation', (t) => {
    if (!bashAvailable()) {
      t.skip('bash is not available on this host');
      return;
    }
    withTemp((tmp) => {
      const repo = makeRepo(tmp);
      const log = path.join(tmp, 'stub.log');
      fs.writeFileSync(log, '');
      const result = runStubbed(UNINSTALL, ['--remove-data', '--dir', toBashPath(repo)], tmp, log);
      assert.strictEqual(result.status, 1, result.stdout);
      assert.match(result.stderr, /تأكيد تفاعلي/);
      assert.match(result.stderr, /لم يُحذف أي شيء/);
      assert.strictEqual(logLines(log).length, 0, 'a refused destructive uninstall touched systemd or compose');

      const lines = UNINSTALL_SRC.split(/\r?\n/);
      const ttyIdx = lines.findIndex((line) => line.includes('-t 0'));
      const readIdx = lines.findIndex((line) => line.includes('read -r -p'));
      const confirmIdx = lines.findIndex((line) => /yes\|YES\|Yes\|نعم/.test(line));
      const guardIdx = lines.findIndex((line) => line.includes("unit_wd=\"$(awk"));
      const destructiveIdx = lines.findIndex((line) => line.trim() === 'docker compose down -v');
      const defaultIdx = lines.findIndex((line) => line.trim() === 'docker compose down');
      assert.ok(ttyIdx >= 0 && readIdx > ttyIdx, 'the TTY guard must precede the confirmation prompt');
      assert.ok(confirmIdx > readIdx, 'the yes branch must follow the prompt');
      assert.ok(guardIdx > confirmIdx, 'the confirmation must precede the systemd unit guard');
      assert.ok(destructiveIdx > guardIdx, 'down -v must live after the unit guard');
      assert.ok(defaultIdx > destructiveIdx, 'the non-destructive default must remain the fallback');
    });
  });

  test('README directs users to the hardened install guide', () => {
    const readme = fs.readFileSync(README, 'utf8');
    assert.match(readme, /لا يحتاج جهازك Node\.js/);
    assert.match(readme, /داخل Docker/);
    assert.match(readme, /bash scripts\/install\.sh/);
    assert.match(readme, /\[دليل التثبيت\]\(docs\/INSTALL\.md\)/);
  });

  test('docs/INSTALL.md documents the same hardened contract', () => {
    const doc = fs.readFileSync(INSTALL_DOC, 'utf8');
    assert.match(doc, /لا يحتاج جهازك Node\.js/);
    assert.match(doc, /داخل Docker/);
    assert.match(doc, /bash scripts\/install\.sh/);
    assert.match(doc, /uninstall\.sh --remove-data/);
    assert.match(doc, /\b3000\b/);
    assert.match(doc, /\b4097\b/);
    assert.match(doc, /WSD_PORT/);
    for (const fact of [
      /127\.0\.0\.1:<WSD_PORT>/,
      /127\.0\.0\.1:4097/,
      /نسخة تطبيق واحدة فقط/,
      /docker-compose\.prod-tls\.yml/,
      /--prod-tls/,
      /--domain/,
      /--email/,
      /--lan-ip/,
      /WSD_TRUSTED_PROXIES=loopback,uniquelocal/,
      /WSD_TRUST_PROXY=1\|true/,
      /client_max_body_size 256m/,
      /\$uri/,
      /check-prod-binding\.sh/,
      /certbot-renew\.timer/,
    ]) {
      assert.match(doc, fact, `docs/INSTALL.md is missing prod-TLS fact: ${fact}`);
    }
    assert.match(doc, /## التثبيت اليدوي — Manual/);
    assert.match(doc, /docker compose up -d --build/);
    assert.match(doc, /`awk` و`grep` و`cut` و`tr`/);
    assert.match(doc, /systemd حقيقي كعملية رقم 1/);
    assert.match(doc, /--no-systemd/);
    assert.match(doc, /WSD_EMBED_PROXY_PORT/);
    assert.match(doc, /تثبيت Madar واحد فقط على كل مضيف/);
    assert.match(doc, /WorkingDirectory/);
    assert.match(doc, /NoNewPrivileges=true/);
    assert.match(doc, /لم يُحذف أي شيء/);
    assert.match(doc, /سحب `--ff-only` ثم إعادة بناء وفحص صحة وتحديث وحدة systemd/);
  });

  test('env examples and production runbook use the canonical trust variable', () => {
    const sources = [
      ['root .env.example', fs.readFileSync(ROOT_ENV_EXAMPLE, 'utf8')],
      ['backend .env.example', fs.readFileSync(BACKEND_ENV_EXAMPLE, 'utf8')],
      ['production runbook', fs.readFileSync(RUNBOOK, 'utf8')],
    ] as const;
    for (const [label, source] of sources) {
      assert.match(source, /WSD_TRUSTED_PROXIES/, `${label} must mention WSD_TRUSTED_PROXIES`);
      assert.doesNotMatch(source, /^[[:space:]]*(?:export[[:space:]]+)?(?:WSD_TRUSTED_PROXIES|WSD_TRUST_PROXY)[[:space:]]*=/m, `${label} must not set a trust variable`);
    }
    assert.match(sources[0][1], /WSD_PORT=3000/);
    assert.match(sources[2][1], /WSD_PORT/);
    assert.match(sources[1][1], /WSD_TRUST_PROXY=1\|true/);
    assert.match(sources[2][1], /منفذ اللوحة المضيف المحدد في `WSD_PORT`/);
  });
});

describe('unknown-flag spawn diagnostics (offline)', () => {
  type FakeBashPatch = {
    status?: number | null;
    signal?: NodeJS.Signals | null;
    error?: { code?: string };
    stdout?: string;
    stderr?: string;
  };

  function fakeBash(patch: FakeBashPatch = {}): BashResult {
    return {
      status: patch.status ?? null,
      signal: patch.signal ?? null,
      error: patch.error ? Object.assign(new Error('synthetic spawn error'), patch.error) : undefined,
      stdout: patch.stdout ?? '',
      stderr: patch.stderr ?? '',
    };
  }

  test('a timeout kill retries exactly once and returns the second outcome', () => {
    const timeout = fakeBash({ signal: 'SIGTERM', error: { code: 'ETIMEDOUT' } });
    const rejected = fakeBash({ status: 1, stderr: 'خيار غير معروف: --definitely-not-a-flag' });
    const calls: string[][] = [];
    const runner: BashRunner = (_script, args) => {
      calls.push(args);
      return calls.length === 1 ? timeout : rejected;
    };
    const outcome = runBashWithTimeoutRetry('install.sh', ['--definitely-not-a-flag'], runner);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(outcome.timedOutOnce, true);
    assert.strictEqual(outcome.result, rejected);
  });

  test('two consecutive timeouts stop at two calls with diagnosable final facts', () => {
    const timeout = fakeBash({ signal: 'SIGTERM', error: { code: 'ETIMEDOUT' } });
    let calls = 0;
    const outcome = runBashWithTimeoutRetry('install.sh', ['--definitely-not-a-flag'], () => {
      calls += 1;
      return timeout;
    });
    assert.strictEqual(calls, 2);
    assert.strictEqual(outcome.timedOutOnce, true);
    const facts = formatBashFacts(outcome.result, outcome.timedOutOnce);
    assert.ok(facts.includes('status=null signal=SIGTERM error=ETIMEDOUT timeoutRetry=yes'), facts);
  });

  test('contract failures and near-miss errors are never retried', () => {
    const cases: FakeBashPatch[] = [
      { status: 1, stderr: 'خيار غير معروف' },
      { status: 1, stderr: 'wrong' },
      { status: 0 },
      { status: 1, error: { code: 'ETIMEDOUT' } },
      { signal: 'SIGTERM', error: { code: 'EACCES' } },
      { signal: 'SIGABRT', error: { code: 'ETIMEDOUT' } },
      { error: { code: 'ETIMEDOUT' } },
      { signal: 'SIGTERM', error: undefined },
    ];
    for (const patch of cases) {
      const result = fakeBash(patch);
      let calls = 0;
      const outcome = runBashWithTimeoutRetry('install.sh', ['--definitely-not-a-flag'], () => {
        calls += 1;
        return result;
      });
      assert.strictEqual(calls, 1, formatBashFacts(result, outcome.timedOutOnce));
      assert.strictEqual(outcome.timedOutOnce, false);
      assert.strictEqual(outcome.result, result);
    }
  });

  test('diagnostic facts stay bounded and leak no path or bulk output', () => {
    const script = path.join(os.tmpdir(), 'not-a-real-install.sh');
    const noisy = fakeBash({
      stderr: 'x'.repeat(1000),
      stdout: 'y'.repeat(1000),
      error: { code: 'ETIMEDOUT' },
    });
    const outcome = runBashWithTimeoutRetry(script, ['--definitely-not-a-flag'], () => noisy);
    const facts = formatBashFacts(outcome.result, outcome.timedOutOnce);
    assert.ok(facts.includes('…'), facts);
    assert.ok(facts.length < 600, `diagnostic facts grew to ${facts.length} chars`);
    assert.ok(!facts.includes(os.tmpdir()), facts);
    assert.ok(!facts.includes(path.basename(script)), facts);
    assert.ok(!facts.includes('x'.repeat(210)), facts);
    assert.ok(!facts.includes('y'.repeat(210)), facts);
    const blank = formatBashFacts(fakeBash({ stderr: '   ', stdout: '' }), false);
    assert.ok(blank.includes('stderr="<empty>" stdout="<empty>"'), blank);
  });
});
