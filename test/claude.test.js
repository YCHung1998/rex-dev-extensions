const test = require('node:test');
const assert = require('node:assert/strict');
const { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { usageEntry, claudeGroups, claude } = require('../claude');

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
