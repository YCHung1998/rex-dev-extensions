const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { saveRateLimits } = require('../claude-statusline');

const script = join(__dirname, '..', 'claude-statusline.js');
const limits = { five_hour: { used_percentage: 23.5, resets_at: 1797500000 } };
const payload = JSON.stringify({ session_id: 'secret-session', cwd: '/private/project', rate_limits: limits });

test('saveRateLimits keeps only rate_limits and a timestamp, readable only by the user', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-statusline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'nested', 'claude-rate-limits.json');
  assert.equal(saveRateLimits(payload, path, 1234), true);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { saved_at: 1234, rate_limits: limits });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const other = join(dir, 'other.json');
  assert.equal(saveRateLimits(JSON.stringify({ cwd: '/x' }), other), false);
  assert.equal(saveRateLimits('not json', other), false);
  assert.equal(existsSync(other), false);
});

test('the status line command saves usage and hands the same input to the wrapped command', t => {
  const cache = mkdtempSync(join(tmpdir(), 'rex-dev-statusline-cache-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [script, ...args],
    { input: payload, encoding: 'utf8', env: { ...process.env, XDG_CACHE_HOME: cache } });
  const wrapped = run('cat; printf " | shown"');
  assert.equal(wrapped.status, 0);
  assert.equal(wrapped.stdout, `${payload} | shown`);
  assert.equal(JSON.parse(readFileSync(join(cache, 'rex-dev-extensions', 'claude-rate-limits.json'), 'utf8')).rate_limits.five_hour.used_percentage, 23.5);
  assert.equal(run('exit 3').status, 3);
  const alone = run();
  assert.equal(alone.status, 0);
  assert.equal(alone.stdout, '');
});
