const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { saveRateLimits } = require('../claude-statusline');
const { mergeReadings, statusDir } = require('../claude');

const script = join(__dirname, '..', 'claude-statusline.js');
const limits = { five_hour: { used_percentage: 23.5, resets_at: 1797500000 } };
const payload = JSON.stringify({ session_id: 'secret-session', cwd: '/private/project', rate_limits: limits });

const tempDir = (t, prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const files = dir => readdirSync(dir).sort();
const merged = dir => mergeReadings(files(dir).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')))).windows;
const reading = (fiveHour, sevenDay) => JSON.stringify({ rate_limits: {
  ...(fiveHour && { five_hour: { used_percentage: fiveHour[0], resets_at: fiveHour[1] } }),
  ...(sevenDay && { seven_day: { used_percentage: sevenDay[0], resets_at: sevenDay[1] } }),
} });

const now = Date.parse('2026-12-17T12:00:00Z');
const reset5h = now / 1000 + 3600;
const reset7d = now / 1000 + 3 * 86_400;

test('saveRateLimits keeps only the plan usage numbers, readable only by the user', t => {
  const dir = join(tempDir(t, 'rex-dev-statusline-'), 'nested', 'profile');
  assert.equal(saveRateLimits(payload, dir, 1234), true);
  const [name] = files(dir);
  assert.deepEqual(files(dir), [name]); // no temporary files left behind
  assert.deepEqual(JSON.parse(readFileSync(join(dir, name), 'utf8')),
    { observed_at: 1234, windows: { five_hour: { used_percentage: 23.5, resets_at: 1797500000 } } });
  assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const other = join(dir, '..', 'other');
  assert.equal(saveRateLimits(JSON.stringify({ cwd: '/x' }), other), false);
  assert.equal(saveRateLimits('not json', other), false);
  assert.equal(existsSync(other), false);
});

test('B2: a writer paused before publishing cannot replace a newer reading, however long it waits', t => {
  const dir = tempDir(t, 'rex-dev-statusline-pause-');
  assert.equal(saveRateLimits(reading([50, reset5h]), dir, now), true);
  // A reads 54% and is paused just before it publishes. Meanwhile B records 58%, and C
  // records 58% again later, as a writer taking over after a long pause would.
  const published = saveRateLimits(reading([54, reset5h]), dir, now + 1000, { beforePublish() {
    assert.equal(saveRateLimits(reading([58, reset5h]), dir, now + 60_000), true);  // B
    assert.equal(saveRateLimits(reading([58, reset5h]), dir, now + 120_000), false); // C: same value
  } });
  assert.equal(published, true); // A's older reading is stored...
  // ...but never shown, never makes 58% look newer, and is pruned straight away.
  assert.deepEqual(merged(dir).five_hour, { used_percentage: 58, resets_at: reset5h, observed_at: now + 60_000 });
  assert.equal(files(dir).length, 1);
});

test('B2: a writer stalled until its temporary file is cleaned up records nothing', t => {
  const dir = tempDir(t, 'rex-dev-statusline-stall-');
  const published = saveRateLimits(reading([54, reset5h]), dir, now, { beforePublish() {
    for (const name of readdirSync(dir)) rmSync(join(dir, name)); // what cleanup does after a minute
    assert.equal(saveRateLimits(reading([58, reset5h]), dir, now + 60_000), true);
  } });
  assert.equal(published, false);
  assert.equal(merged(dir).five_hour.used_percentage, 58);
});

test('B2: the result is the same whatever order sessions write in', t => {
  const readings = [
    [reading([54, reset5h], [20, reset7d]), now],
    [reading([58, reset5h], [21, reset7d]), now + 60_000],
    [reading([54, reset5h], [20, reset7d]), now + 120_000],  // a stale session replays
    [reading([90, reset5h - 5 * 3600]), now + 180_000],      // a reading from the previous window
    [reading([60, reset5h], [20, reset7d]), now + 300_000],  // 5h moves on, 7d is behind
  ];
  const permutations = list => list.length <= 1 ? [list]
    : list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [item, ...rest]));
  const expected = {
    five_hour: { used_percentage: 60, resets_at: reset5h, observed_at: now + 300_000 },
    seven_day: { used_percentage: 21, resets_at: reset7d, observed_at: now + 60_000 },
  };
  for (const order of permutations(readings)) {
    const dir = tempDir(t, 'rex-dev-statusline-order-');
    for (const [input, time] of order) saveRateLimits(input, dir, time);
    assert.deepEqual(merged(dir), expected);
  }
});

test('B2: repeating a value is not a new observation; a new window may start lower', t => {
  const dir = tempDir(t, 'rex-dev-statusline-window-');
  assert.equal(saveRateLimits(reading([58, reset5h], [21, reset7d]), dir, now), true);
  assert.equal(saveRateLimits(reading([58, reset5h], [21, reset7d]), dir, now + 600_000), false);
  assert.equal(merged(dir).five_hour.observed_at, now);
  assert.equal(saveRateLimits(reading([3, reset5h + 5 * 3600]), dir, now + 4000_000), true);
  assert.deepEqual(merged(dir).five_hour, { used_percentage: 3, resets_at: reset5h + 5 * 3600, observed_at: now + 4000_000 });
  assert.deepEqual(merged(dir).seven_day, { used_percentage: 21, resets_at: reset7d, observed_at: now });
  // Readings whose windows have all reset are removed as well.
  const later = (reset7d + 1) * 1000;
  assert.equal(saveRateLimits(reading([5, reset7d + 3600], [1, reset7d + 7 * 86_400]), dir, later), true);
  assert.equal(files(dir).length, 1);
  assert.equal(merged(dir).seven_day.used_percentage, 1);
});

test('the status line command saves usage and hands the same input to the wrapped command', t => {
  const cache = tempDir(t, 'rex-dev-statusline-cache-');
  const env = { ...process.env, XDG_CACHE_HOME: cache, CLAUDE_CONFIG_DIR: join(cache, 'profile') };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { input: payload, encoding: 'utf8', env });
  const wrapped = run('cat; printf " | shown"');
  assert.equal(wrapped.status, 0);
  assert.equal(wrapped.stdout, `${payload} | shown`);
  assert.equal(merged(statusDir(env)).five_hour.used_percentage, 23.5);
  assert.equal(run('exit 3').status, 3);
  const alone = run();
  assert.equal(alone.status, 0);
  assert.equal(alone.stdout, '');
});
