const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { saveRateLimits } = require('../claude-statusline');
const { statusFile } = require('../claude');

const script = join(__dirname, '..', 'claude-statusline.js');
const limits = { five_hour: { used_percentage: 23.5, resets_at: 1797500000 } };
const payload = JSON.stringify({ session_id: 'secret-session', cwd: '/private/project', rate_limits: limits });

test('saveRateLimits keeps only the plan usage numbers, readable only by the user', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-statusline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'nested', 'profile.json');
  assert.equal(saveRateLimits(payload, path, 1234), true);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { version: 2, windows: {
    five_hour: { used_percentage: 23.5, resets_at: 1797500000, observed_at: 1234 },
  } });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(existsSync(`${path}.lock`), false);
  const other = join(dir, 'other.json');
  assert.equal(saveRateLimits(JSON.stringify({ cwd: '/x' }), other), false);
  assert.equal(saveRateLimits('not json', other), false);
  assert.equal(existsSync(other), false);
});

const reading = (fiveHour, sevenDay) => JSON.stringify({ rate_limits: {
  five_hour: { used_percentage: fiveHour[0], resets_at: fiveHour[1] },
  ...(sevenDay && { seven_day: { used_percentage: sevenDay[0], resets_at: sevenDay[1] } }),
} });

test('B2: a stale session cannot replace a newer reading or make it look freshly observed', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-statusline-merge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'profile.json');
  const now = Date.parse('2026-12-17T12:00:00Z');
  const reset5h = now / 1000 + 3600;
  const reset7d = now / 1000 + 3 * 86_400;
  const windows = () => JSON.parse(readFileSync(path, 'utf8')).windows;

  // Sessions A and B of one profile, same reset windows, interleaved.
  assert.equal(saveRateLimits(reading([54, reset5h], [20, reset7d]), path, now), true);       // A
  assert.equal(saveRateLimits(reading([58, reset5h], [21, reset7d]), path, now + 60_000), true); // B, newer
  assert.equal(saveRateLimits(reading([54, reset5h], [20, reset7d]), path, now + 120_000), false); // A replays
  assert.deepEqual(windows().five_hour, { used_percentage: 58, resets_at: reset5h, observed_at: now + 60_000 });
  assert.deepEqual(windows().seven_day, { used_percentage: 21, resets_at: reset7d, observed_at: now + 60_000 });
  // Repeating the same value is not a new observation either.
  assert.equal(saveRateLimits(reading([58, reset5h], [21, reset7d]), path, now + 180_000), false);
  assert.equal(windows().five_hour.observed_at, now + 60_000);
  // A reading from an earlier window is stale too, whatever its percentage.
  assert.equal(saveRateLimits(reading([90, reset5h - 5 * 3600]), path, now + 240_000), false);
  assert.equal(windows().five_hour.used_percentage, 58);

  // Only the window that moves forward is updated; the other keeps its value and age.
  assert.equal(saveRateLimits(reading([60, reset5h], [20, reset7d]), path, now + 300_000), true);
  assert.deepEqual(windows().five_hour, { used_percentage: 60, resets_at: reset5h, observed_at: now + 300_000 });
  assert.deepEqual(windows().seven_day, { used_percentage: 21, resets_at: reset7d, observed_at: now + 60_000 });

  // A new 5h window legitimately starts lower.
  assert.equal(saveRateLimits(reading([3, reset5h + 5 * 3600]), path, now + 4000_000), true);
  assert.deepEqual(windows().five_hour, { used_percentage: 3, resets_at: reset5h + 5 * 3600, observed_at: now + 4000_000 });
  assert.equal(windows().seven_day.used_percentage, 21); // absent from that reading: kept
});

test('the status line command saves usage and hands the same input to the wrapped command', t => {
  const cache = mkdtempSync(join(tmpdir(), 'rex-dev-statusline-cache-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const env = { ...process.env, XDG_CACHE_HOME: cache, CLAUDE_CONFIG_DIR: join(cache, 'profile') };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { input: payload, encoding: 'utf8', env });
  const wrapped = run('cat; printf " | shown"');
  assert.equal(wrapped.status, 0);
  assert.equal(wrapped.stdout, `${payload} | shown`);
  assert.equal(JSON.parse(readFileSync(statusFile(env), 'utf8')).windows.five_hour.used_percentage, 23.5);
  assert.equal(run('exit 3').status, 3);
  const alone = run();
  assert.equal(alone.status, 0);
  assert.equal(alone.stdout, '');
});
