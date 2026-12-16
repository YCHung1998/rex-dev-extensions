const test = require('node:test');
const assert = require('node:assert/strict');
const { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { usageEntry, claudeGroups, claude, planGroups } = require('../claude');

const reply = (id, time, usage, extra = {}) => JSON.stringify({
  type: 'assistant', timestamp: new Date(time).toISOString(), requestId: 'req_1',
  message: { id, model: 'claude-test', usage }, ...extra,
});

test('usageEntry sums the four token counters of an assistant reply', () => {
  const time = Date.parse('2026-12-15T10:00:00.000Z');
  const usage = { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 };
  assert.deepEqual(usageEntry(reply('msg_1', time, usage)), { key: 'msg_1:req_1', time, tokens: 100 });
  assert.equal(usageEntry(reply('msg_2', time, { output_tokens: 7 })).tokens, 7);
});

test('usageEntry ignores user lines, broken JSON, missing usage and bad timestamps', () => {
  assert.equal(usageEntry(JSON.stringify({ type: 'user', message: { content: 'usage' } })), null);
  assert.equal(usageEntry('{"usage": broken'), null);
  assert.equal(usageEntry(JSON.stringify({ type: 'assistant', message: { id: 'x' } })), null);
  assert.equal(usageEntry(reply('msg_3', 0, { output_tokens: 1 }, { timestamp: 'not a date' })), null);
});

test('claudeGroups counts each reply once and splits 5h / 7d rolling windows', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const hoursAgo = h => now - h * 3600_000;
  const entries = [
    { key: 'a:1', time: hoursAgo(1), tokens: 100 },
    { key: 'a:1', time: hoursAgo(1), tokens: 100 },    // same reply logged twice
    { key: 'b:1', time: hoursAgo(6), tokens: 1000 },   // outside 5h, inside 7d
    { key: 'c:1', time: hoursAgo(24 * 8), tokens: 5 }, // older than 7d
    { key: 'd:1', time: now + 60_000, tokens: 7 },     // clock skew: future entries are ignored
  ];
  assert.deepEqual(claudeGroups(entries, now), [
    { name: 'Claude Code', rows: [{ window: '5h', tokens: 100 }, { window: '7d', tokens: 1100 }] },
  ]);
});

test('claude() reads nested session and subagent logs and skips files untouched for 7 days', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-claude-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  mkdirSync(join(dir, 'proj', 'sess', 'subagents'), { recursive: true });
  const twice = reply('m1', now - 60_000, { output_tokens: 10 });
  writeFileSync(join(dir, 'proj', 'sess.jsonl'), `${twice}\n${twice}\n`);
  writeFileSync(join(dir, 'proj', 'sess', 'subagents', 'agent-1.jsonl'), reply('m2', now - 2 * 3600_000, { output_tokens: 5 }) + '\n');
  // Content looks recent, but the file itself has not changed for 8 days, so it is not read.
  const old = join(dir, 'proj', 'old.jsonl');
  writeFileSync(old, reply('m3', now - 60_000, { output_tokens: 999 }) + '\n');
  const eightDaysAgo = (now - 8 * 86_400_000) / 1000;
  utimesSync(old, eightDaysAgo, eightDaysAgo);
  const [group] = await claude(undefined, { dir, now, status: join(dir, 'no-status.json') });
  assert.deepEqual(group.rows, [{ window: '5h', tokens: 15 }, { window: '7d', tokens: 15 }]);
});

test('claude() reports a missing log directory as ENOENT so the panel shows its hint', async () => {
  await assert.rejects(claude(undefined, { dir: join(tmpdir(), 'rex-dev-no-such-claude-dir'), status: join(tmpdir(), 'rex-dev-no-such-status.json') }), { code: 'ENOENT' });
});

test('claude() reuses parsed results until a file changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-claude-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const file = join(dir, 'proj', 'sess.jsonl');
  mkdirSync(join(dir, 'proj'));
  const stamp = Math.floor(now / 1000) - 60; // whole seconds, so restoring it is exact
  writeFileSync(file, reply('m1', now - 60_000, { output_tokens: 10 }) + '\n');
  utimesSync(file, stamp, stamp);
  assert.equal((await claude(undefined, { dir, now, status: join(dir, 'no-status.json') }))[0].rows[0].tokens, 10);
  // Same size and mtime: the cached result is used, even though the bytes differ.
  writeFileSync(file, reply('m1', now - 60_000, { output_tokens: 99 }) + '\n');
  utimesSync(file, stamp, stamp);
  assert.equal((await claude(undefined, { dir, now, status: join(dir, 'no-status.json') }))[0].rows[0].tokens, 10);
  // A real change (new size) is read again.
  appendFileSync(file, reply('m2', now - 60_000, { output_tokens: 5 }) + '\n');
  assert.equal((await claude(undefined, { dir, now, status: join(dir, 'no-status.json') }))[0].rows[0].tokens, 104);
});

test('claudeGroups keeps the full count when a reply is copied elsewhere with zeroed usage, in any order', () => {
  // Seen in real logs: a continued session repeats an earlier reply with all counters at 0,
  // and the duplicate lines of one reply carry timestamps a few seconds apart.
  const now = Date.parse('2026-12-15T12:00:00Z');
  const real = { key: 'm:1', time: now - 2 * 86_400_000, tokens: 310_264 };
  const later = { ...real, time: real.time + 9_000 };
  const zeroed = { ...real, tokens: 0 };
  const expected = [{ name: 'Claude Code', rows: [{ window: '5h', tokens: 0 }, { window: '7d', tokens: 310_264 }] }];
  assert.deepEqual(claudeGroups([real, later, zeroed], now), expected);
  assert.deepEqual(claudeGroups([zeroed, later, real], now), expected);
  // The earliest timestamp decides the window, whatever order the lines arrive in.
  const edge = now - 5 * 3600_000;
  const inside = { key: 'e:1', time: edge, tokens: 3 };
  const outside = { key: 'e:1', time: edge - 1, tokens: 3 };
  assert.equal(claudeGroups([inside, outside], now)[0].rows[0].tokens, 0);
  assert.equal(claudeGroups([outside, inside], now)[0].rows[0].tokens, 0);
});

test('planGroups turns saved status line rate limits into quota rows like Codex', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const saved = { saved_at: now - 60_000, rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: now / 1000 + 2 * 3600 },
    seven_day: { used_percentage: 41, resets_at: now / 1000 + 4 * 86_400 },
  } };
  assert.deepEqual(planGroups(saved, now), [{ name: 'Claude Code', updated: now - 60_000, rows: [
    { window: '5h', used: 24, reset: now + 2 * 3600_000 },
    { window: '7d', used: 41, reset: now + 4 * 86_400_000 },
  ] }]);
});

test('planGroups shows a dash for a window past its reset and ignores missing data', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const saved = { saved_at: now - 3 * 3600_000, rate_limits: {
    five_hour: { used_percentage: 80, resets_at: now / 1000 - 60 },
    seven_day: { used_percentage: 41, resets_at: now / 1000 + 86_400 },
  } };
  assert.deepEqual(planGroups(saved, now)[0].rows[0], { window: '5h', used: null, reset: null });
  assert.equal(planGroups(null, now), null);
  assert.equal(planGroups({ saved_at: now, rate_limits: {} }, now), null);
});

test('claude() prefers saved plan usage and falls back to log tokens without it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-claude-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  mkdirSync(join(dir, 'proj'));
  writeFileSync(join(dir, 'proj', 'sess.jsonl'), reply('m1', now - 60_000, { output_tokens: 10 }) + '\n');
  const status = join(dir, 'status.json');
  assert.deepEqual((await claude(undefined, { dir, now, status }))[0].rows[0], { window: '5h', tokens: 10 });
  writeFileSync(status, JSON.stringify({ saved_at: now, rate_limits: { five_hour: { used_percentage: 7, resets_at: now / 1000 + 600 } } }));
  assert.deepEqual((await claude(undefined, { dir, now, status }))[0].rows, [{ window: '5h', used: 7, reset: now + 600_000 }]);
  writeFileSync(status, '{ broken');
  assert.deepEqual((await claude(undefined, { dir, now, status }))[0].rows[0], { window: '5h', tokens: 10 });
});
