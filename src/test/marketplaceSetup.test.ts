// scripts/marketplace-oidc.sh, run against a stub `gh` that answers from environment variables
// and logs every call: --dry-run must write nothing, a real run must write only what is missing.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'marketplace-oidc.sh');
// A POSIX shell script: Windows has no `sh` to run it with, and the owner runs it on a Mac.
const skip = process.platform === 'win32' ? 'needs a POSIX sh' : false;

// GH_AUTH: exit code of `gh auth status`; GH_ADMIN: .permissions.admin, or `error` (502); GH_ENV: `absent` (404),
// `error` (502) or the environment's custom_branch_policies; GH_POLICIES: the branch policies, `type:name` a line.
// GH_NOISE: a log line on stderr on every call, as GH_DEBUG makes gh write even on success.
// GH_POLICY_ERROR / GH_WRITE_ERROR: fail a policy read / write with the given HTTP status.
// A PUT makes the environment, so the reads after it find one.
const STUB = `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_LOG"
[ -n "\${GH_NOISE:-}" ] && echo "* Request to https://api.github.com/$*" >&2
if [ "$1" = api ] && { [ "$2" != --hostname ] || [ "$3" != github.com ]; }; then
  echo "stub gh: API call must target github.com, not GH_HOST" >&2
  exit 9
fi
case "$*" in
  "auth status --active --hostname github.com") exit "\${GH_AUTH:-0}" ;;
  "api --hostname github.com -X "*) [ -n "\${GH_WRITE_ERROR:-}" ] && { echo "gh: write failed (HTTP $GH_WRITE_ERROR)" >&2; exit 1; }
    case "$*" in *"-X PUT "*) : > "$GH_LOG.made" ;; esac; echo '{}' ;;
  *deployment-branch-policies*) [ -n "\${GH_POLICY_ERROR:-}" ] && { echo "gh: policy read failed (HTTP $GH_POLICY_ERROR)" >&2; exit 1; }
    [ "$GH_ENV" = absent ] && [ ! -e "$GH_LOG.made" ] && { echo 'HTTP 404' >&2; exit 1; }; printf '%b' "\${GH_POLICIES:-}" ;;
  *environments/*) [ "$GH_ENV" = absent ] && { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    [ "$GH_ENV" = error ] && { echo 'gh: Server Error (HTTP 502)' >&2; exit 1; }; echo "$GH_ENV" ;;
  "api --hostname github.com repos/"*) [ "\${GH_ADMIN:-}" = error ] && { echo 'gh: Server Error (HTTP 502)' >&2; exit 1; }; echo "\${GH_ADMIN:-true}" ;;
  *) echo "stub gh: unexpected $*" >&2; exit 9 ;;
esac
`;

function run(args: string[], env: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheepfold-mkt-'));
  try {
    fs.writeFileSync(path.join(dir, 'gh'), STUB, { mode: 0o755 });
    const log = path.join(dir, 'gh.log');
    fs.writeFileSync(log, '');
    // A real gh found by mistake signs in to nothing: no token, no config.
    const r = spawnSync('sh', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}`, GH_LOG: log, GH_TOKEN: 'invalid', GH_CONFIG_DIR: dir, ...env },
    });
    const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    return { code: r.status, out: r.stdout, err: r.stderr, calls, writes: calls.filter(c => c.startsWith('api --hostname github.com -X ')) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('--dry-run on a repo without the environment prints both writes, quoted, and runs neither', { skip }, () => {
  const r = run(['--dry-run'], { GH_ENV: 'absent' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.writes, [], 'no write reached gh');
  assert.match(r.out, /would run: gh api --hostname github\.com -X PUT repos\/220labs\/sheepfold\/environments\/marketplace -F 'deployment_branch_policy\[protected_branches\]=false' -F 'deployment_branch_policy\[custom_branch_policies\]=true'/);
  assert.match(r.out, /would run: gh api --hostname github\.com -X POST repos\/220labs\/sheepfold\/environments\/marketplace\/deployment-branch-policies -f name=main -f type=branch/);
  for (const field of [/Repository owner {2}220labs/, /Repository {8}sheepfold/, /Workflow {10}marketplace\.yml/, /Environment {7}marketplace/]) {
    assert.match(r.out, field, 'the Marketplace policy, field by field');
  }
  assert.match(r.out, /manage\/publishers\/220labs/, 'the publisher comes from package.json');
  assert.match(r.out, /dry run: nothing above was written/);
});

test('a real run on a fresh repo writes the environment, then its main policy', { skip }, () => {
  const r = run([], { GH_ENV: 'absent' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.writes, [
    'api --hostname github.com -X PUT repos/220labs/sheepfold/environments/marketplace -F deployment_branch_policy[protected_branches]=false -F deployment_branch_policy[custom_branch_policies]=true',
    'api --hostname github.com -X POST repos/220labs/sheepfold/environments/marketplace/deployment-branch-policies -f name=main -f type=branch',
  ]);
  assert.doesNotMatch(r.out, /dry run/);
});

test('an enterprise GH_HOST cannot redirect setup reads or writes away from github.com', { skip }, () => {
  for (const args of [[], ['--dry-run']]) {
    for (const custom of ['absent', 'true']) {
      const r = run(args, { GH_HOST: 'git.enterprise.example', GH_ENV: custom });
      assert.equal(r.code, 0, r.err);
      assert.equal(r.calls[0], 'auth status --active --hostname github.com');
      const apiCalls = r.calls.filter(c => c.startsWith('api '));
      assert.equal(apiCalls.length, args.length ? (custom === 'absent' ? 2 : 3) : (custom === 'absent' ? 5 : 4));
      for (const call of apiCalls) {
        assert.ok(call.startsWith('api --hostname github.com '), call);
      }
      assert.equal(r.writes.length, args.length ? 0 : (custom === 'absent' ? 2 : 1));
      if (args.length) {
        assert.match(r.out, /would run: gh api --hostname github\.com -X POST/);
      }
    }
  }
});

test('a second run changes nothing; an open environment is narrowed', { skip }, () => {
  const done = run([], { GH_ENV: 'true', GH_POLICIES: 'branch:main\\n' });
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(done.writes, [], 'idempotent');
  assert.match(done.out, /ok: environment marketplace/);
  assert.match(done.out, /ok: marketplace deploys from main/);
  const open = run(['--dry-run'], { GH_ENV: 'false', GH_POLICIES: '' });
  assert.equal(open.code, 0, open.err);
  assert.deepEqual(open.writes, []);
  assert.match(open.out, /narrowing it\nwould run: gh api --hostname github\.com -X PUT/, 'an environment open to any branch is narrowed');
  assert.match(open.out, /would run: gh api --hostname github\.com -X POST/);
  assert.equal(open.calls.some(c => c.includes('deployment-branch-policies')), false, 'a dry run reads no policies before custom ones are on');
});

test('extra branch or tag policies stop setup without changing them or printing the publisher policy', { skip }, () => {
  for (const args of [[], ['--dry-run']]) {
    for (const policies of ['branch:main\\nbranch:release/*\\n', 'tag:main\\n', 'branch:*\\n']) {
      const r = run(args, { GH_ENV: 'true', GH_POLICIES: policies });
      assert.equal(r.code, 1, r.err);
      assert.deepEqual(r.writes, [], 'existing policies are left for the owner to review');
      assert.match(r.err, /setup is incomplete/);
      for (const policy of policies.split('\\n').filter(p => p && p !== 'branch:main')) {
        assert.ok(r.err.includes(`  ${policy}\n`), `names ${policy} literally`);
      }
      assert.doesNotMatch(r.out, /Trusted Publishing|would run:/);
    }
  }
});

test('a failed branch-policy read never becomes an empty policy list', { skip }, () => {
  for (const status of ['403', '404', '429', '502']) {
    const r = run([], { GH_ENV: 'true', GH_POLICY_ERROR: status });
    assert.equal(r.code, 1);
    assert.match(r.err, /could not read marketplace's branch policies/);
    assert.ok(r.err.includes(`HTTP ${status}`));
    assert.deepEqual(r.writes, []);
    assert.doesNotMatch(r.out, /Trusted Publishing/);
  }
});

test('a failed environment or branch-policy write stops before publisher setup', { skip }, () => {
  for (const custom of ['absent', 'true']) {
    const r = run([], { GH_ENV: custom, GH_WRITE_ERROR: '403' });
    assert.equal(r.code, 1);
    assert.match(r.err, /HTTP 403/);
    assert.equal(r.writes.length, 1, 'no later write follows the failure');
    assert.ok(r.writes[0].startsWith(custom === 'absent' ? 'api --hostname github.com -X PUT ' : 'api --hostname github.com -X POST '));
    assert.doesNotMatch(r.out, /Trusted Publishing/);
  }
});

test('refuses without a signed-in gh, or without admin rights, before any write', { skip }, () => {
  const out = run(['--dry-run'], { GH_AUTH: '1', GH_ENV: 'absent' });
  assert.equal(out.code, 1);
  assert.match(out.err, /not signed in/);
  assert.deepEqual(out.calls, ['auth status --active --hostname github.com'], 'only the active github.com login counts');
  const viewer = run([], { GH_ADMIN: 'false', GH_ENV: 'absent' });
  assert.equal(viewer.code, 1);
  assert.match(viewer.err, /not an admin/);
  assert.deepEqual(viewer.writes, []);
  const blip = run([], { GH_ADMIN: 'error', GH_ENV: 'absent' });
  assert.equal(blip.code, 1);
  assert.match(blip.err, /could not read 220labs\/sheepfold: .*HTTP 502/, 'a failed read says why');
  assert.doesNotMatch(blip.err, /not an admin/, 'and is never taken for missing rights');
  assert.deepEqual(blip.writes, []);
});

test('--repo takes <owner>/<name> and nothing else', { skip }, () => {
  const other = run(['--dry-run', '--repo', 'example/app'], { GH_ENV: 'absent' });
  assert.equal(other.code, 0, other.err);
  assert.match(other.out, /Repository owner {2}example\n {6}Repository {8}app\n/);
  for (const bad of ['app', 'a/b/c', '/app', 'example/']) {
    assert.equal(run(['--dry-run', '--repo', bad], {}).code, 2, bad);
  }
});

test('a failed environment read other than a 404 stops before any write', { skip }, () => {
  const r = run([], { GH_ENV: 'error' });
  assert.equal(r.code, 1);
  assert.match(r.err, /could not read environment marketplace .*HTTP 502/);
  assert.deepEqual(r.writes, [], 'a 5xx is never taken for absent');
  assert.doesNotMatch(r.out, /creating it/);
});

test('gh logging to stderr on a successful read changes nothing', { skip }, () => {
  const r = run([], { GH_ENV: 'true', GH_POLICIES: 'branch:main\\n', GH_NOISE: '1' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.writes, [], 'a correct environment is left alone');
  assert.match(r.out, /ok: environment marketplace/);
  assert.equal(r.calls.filter(c => c.includes('deployment-branch-policies')).every(c => c.startsWith('api --hostname github.com --paginate ')), true, 'every page of policies is read');
});

// The publish step names vsce by hand (`npx --yes @vscode/vsce@X`), and its comment promises the
// version the check packages with. A lock moved alone (an `npm install`, a bot) would break that
// promise silently; 4.0.0 → 4.1.1 had to change both by hand (2026-12-13).
test('marketplace.yml publishes with the vsce version package-lock.json resolves', () => {
  const root = path.join(__dirname, '..', '..');
  const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'marketplace.yml'), 'utf8');
  const pins = [...workflow.matchAll(/@vscode\/vsce@(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  assert.ok(pins.length > 0, 'marketplace.yml names no pinned @vscode/vsce');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const locked = lock.packages['node_modules/@vscode/vsce'].version;
  for (const pin of pins) assert.equal(pin, locked);
});
