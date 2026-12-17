const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } = require('node:fs');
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
  // A reads 54% and is paused just before it publishes; meanwhile B records 58%.
  const published = saveRateLimits(reading([54, reset5h]), dir, now + 1000, { beforePublish() {
    assert.equal(saveRateLimits(reading([58, reset5h]), dir, now + 60_000), true); // B
  } });
  assert.equal(published, true); // A's older reading is stored...
  // ...but never shown, never makes 58% look newer, and is pruned straight away.
  assert.deepEqual(merged(dir).five_hour, { used_percentage: 58, resets_at: reset5h, observed_at: now + 60_000 });
  assert.equal(files(dir).length, 1);
});

test('B2: a writer pruning from an out-of-date listing never removes the newest reading', t => {
  const dir = tempDir(t, 'rex-dev-statusline-prune-');
  saveRateLimits(reading([56, reset5h]), dir, now);
  // A records 58% and lists the folder (56%, 58%), then pauses before deleting anything.
  saveRateLimits(reading([58, reset5h]), dir, now + 60_000, { afterListing() {
    // Meanwhile B records 60% and prunes both files A listed; C re-observes 60% later.
    assert.equal(saveRateLimits(reading([60, reset5h]), dir, now + 120_000), true);
    assert.equal(saveRateLimits(reading([60, reset5h]), dir, now + 180_000), true);
  } });
  // A resumes and deletes what its listing said was behind: never B's or C's files.
  assert.deepEqual(merged(dir).five_hour, { used_percentage: 60, resets_at: reset5h, observed_at: now + 180_000 });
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

test('an active session keeps the age fresh; an idle session repeating old numbers does not', t => {
  const dir = tempDir(t, 'rex-dev-statusline-age-');
  const transcripts = tempDir(t, 'rex-dev-statusline-transcripts-');
  // The status line input names the session's transcript; its last write dates the response.
  const session = (name, at) => {
    const path = join(transcripts, `${name}.jsonl`);
    writeFileSync(path, '{}\n');
    utimesSync(path, at / 1000, at / 1000);
    return path;
  };
  const input = (transcript, fiveHour, sevenDay) =>
    JSON.stringify({ ...JSON.parse(reading(fiveHour, sevenDay)), transcript_path: transcript });

  const active = session('active', now);
  assert.equal(saveRateLimits(input(active, [58, reset5h], [63, reset7d]), dir, now), true);
  // 40 minutes later the active session gets another response with the same numbers: still current.
  utimesSync(active, (now + 40 * 60_000) / 1000, (now + 40 * 60_000) / 1000);
  assert.equal(saveRateLimits(input(active, [58, reset5h], [63, reset7d]), dir, now + 40 * 60_000), true);
  assert.equal(merged(dir).seven_day.observed_at, now + 40 * 60_000);
  // An idle session's status line repeats its last response from 30 minutes in: no fresher.
  const idle = session('idle', now + 30 * 60_000);
  saveRateLimits(input(idle, [58, reset5h], [63, reset7d]), dir, now + 50 * 60_000);
  saveRateLimits(input(idle, [54, reset5h], [63, reset7d]), dir, now + 50 * 60_000);
  assert.deepEqual(merged(dir), {
    five_hour: { used_percentage: 58, resets_at: reset5h, observed_at: now + 40 * 60_000 },
    seven_day: { used_percentage: 63, resets_at: reset7d, observed_at: now + 40 * 60_000 },
  });
  // Repeating the very same reading adds nothing, and the folder keeps a single file.
  assert.equal(saveRateLimits(input(active, [58, reset5h], [63, reset7d]), dir, now + 40 * 60_000), false);
  assert.equal(files(dir).length, 1);
  // A transcript time in the future (clock change) never dates a reading past now.
  utimesSync(active, (now + 99 * 60_000) / 1000, (now + 99 * 60_000) / 1000);
  saveRateLimits(input(active, [59, reset5h], [63, reset7d]), dir, now + 60 * 60_000);
  assert.equal(merged(dir).five_hour.observed_at, now + 60 * 60_000);
});

test('readings do not pile up while one window stays the same', t => {
  const dir = tempDir(t, 'rex-dev-statusline-pile-');
  for (let used = 20; used <= 30; used++) {
    saveRateLimits(reading([used, reset5h], [63, reset7d]), dir, now + used * 60_000);
  }
  assert.equal(files(dir).length, 1);
  assert.equal(merged(dir).five_hour.used_percentage, 30);
});

test('a new window may start lower, and readings whose windows have all reset are removed', t => {
  const dir = tempDir(t, 'rex-dev-statusline-window-');
  assert.equal(saveRateLimits(reading([58, reset5h], [21, reset7d]), dir, now), true);
  assert.equal(saveRateLimits(reading([3, reset5h + 5 * 3600]), dir, now + 4000_000), true);
  assert.deepEqual(merged(dir).five_hour, { used_percentage: 3, resets_at: reset5h + 5 * 3600, observed_at: now + 4000_000 });
  assert.deepEqual(merged(dir).seven_day, { used_percentage: 21, resets_at: reset7d, observed_at: now });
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
