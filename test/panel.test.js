const test = require('node:test');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { codexGroups, agyGroups, repository } = require('../sources');
const { clean, quota } = require('../panel');
const { openSettings, parseSettings, saveSettings, toggleSetting, visibleGroups } = require('../settings');

test('Codex weekly-only plan has no invented 5h limit; reset is Unix seconds', () => {
  const [group] = codexGroups({ rateLimits: {
    primary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1797908813 }, secondary: null,
  } });
  assert.deepEqual(group.rows, [{ window: '7d', used: 2, reset: 1797908813000 }]);
});

test('Codex preserves both windows when present and distinguishes zero use from missing quota', () => {
  const [group] = codexGroups({ rateLimits: {
    primary: { usedPercent: 0, windowDurationMins: 300 }, secondary: { usedPercent: 100, windowDurationMins: 10080 },
  } });
  assert.deepEqual(group.rows.map(r => [r.window, r.used]), [['5h', 0], ['7d', 100]]);
  assert.throws(() => codexGroups({ rateLimits: { primary: null } }), /No Codex quota/);
});

test('Antigravity inverts remaining fractions once, keeps model groups and does not invent resets', () => {
  const time = '2026-12-19T03:10:08Z';
  const [gemini, other] = agyGroups({ command: { data: { groups: [
    { name: 'Gemini Models', buckets: [
      { window: 'weekly', remaining_fraction: 0.5456, reset_time: time },
      { window: '5h', remaining_fraction: 0 },
    ] },
    { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 1 }, { window: 'weekly' }] },
  ] } } });
  assert.deepEqual(gemini.rows, [
    { window: '5h', used: 100, reset: null }, { window: '7d', used: 45, reset: Date.parse(time) },
  ]);
  assert.match(other.name, /Claude and GPT/);
  assert.deepEqual(other.rows.map(row => row.used), [0, null]);
  assert.doesNotMatch(stripVTControlCharacters(quota(other.rows[1], 36, parseSettings('{"display":"remaining"}', 'usage'))), /%|NaN|00:00/);
});

test('untrusted GitHub titles cannot set terminal captions, add lines or change text direction', () => {
  const title = clean('繁體中文\x1b]0;caption\x07\n\x9b31m\u202etest');
  assert.match(title, /^繁體中文/);
  assert.doesNotMatch(title, /[\p{Cc}\u202e]/u);
});

test('nested directories follow origin, never an unrelated fork or non-GitHub remote', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'rex-repo-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  const child = join(cwd, 'nested folder');
  mkdirSync(child);
  assert.equal(await repository(child), null);
  git('remote', 'add', 'upstream', 'https://github.com/parent/project.git');
  git('remote', 'add', 'origin', 'git@github.com:team/fork.git');
  assert.equal(await repository(child), 'team/fork');
  git('remote', 'set-url', 'origin', 'https://github.com/org/another.git');
  assert.equal(await repository(child), 'org/another');
  git('remote', 'set-url', 'origin', 'https://github.com.example.org/org/another.git');
  assert.equal(await repository(child), null);
});

test('usage filters apply to the selected group and window without hiding Codex', () => {
  const config = parseSettings('{"antigravityGroups":["Gemini"],"windows":["7d"]}', 'usage');
  const rows = [{ window: '5h', used: 0 }, { window: '7d', used: 37 }];
  const groups = [{ name: 'Gemini', rows }, { name: 'Claude and GPT', rows }];
  assert.deepEqual(visibleGroups(groups, 'antigravity', config), [{ name: 'Gemini', rows: [rows[1]] }]);
  assert.deepEqual(visibleGroups([{ name: 'Codex', rows }], 'codex', config), [{ name: 'Codex', rows: [rows[1]] }]);
});

test('remaining inverts both bar and percent; reset and bar can be hidden separately', () => {
  const row = { window: '5h', used: 25, reset: 1797908813000 };
  const render = options => stripVTControlCharacters(quota(row, 28, parseSettings(JSON.stringify(options), 'usage')));
  assert.match(render({ display: 'remaining', showReset: false }), /█{12}░{4} +75%$/);
  assert.match(render({ display: 'used', showBar: false }), /^ +5h +25% +\d\d\/\d\d \d\d:\d\d$/);
});

test('invalid settings report the bad field instead of silently using another unit or provider', () => {
  assert.throws(() => parseSettings('{"display":"free"}', 'usage'), /display/);
  assert.throws(() => parseSettings('{"providers":["unknown"]}', 'usage'), /providers/);
  assert.throws(() => parseSettings('{"language":"bad"}', 'usage'), /language/);
  assert.throws(() => parseSettings('{"showBar":"false"}', 'usage'), /showBar/);
  assert.throws(() => parseSettings('{"showIssues":"false"}', 'github'), /showIssues/);
  assert.throws(() => parseSettings('{"providers":["codex"]}', 'github'), /providers/);
  assert.throws(() => parseSettings('{"showNumber":true}', 'usage'), /showNumber/);
});

test('fresh checkout needs no local settings until the first change', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-first-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const panel of ['github', 'usage']) {
    const path = join(dir, `${panel}.json`);
    const menu = openSettings(path, panel);
    const other = openSettings(path, panel);
    saveSettings(path, menu);
    assert.equal(existsSync(path), false);
    menu.cursor = menu.rows.findIndex(([key]) => key === 'language');
    toggleSetting(menu);
    assert.equal(saveSettings(path, menu), true);
    assert.equal(saveSettings(path, other), false);
    assert.equal(openSettings(path, panel).draft.language, menu.draft.language);
    writeFileSync(path, '{');
    assert.throws(() => openSettings(path, panel), SyntaxError);
  }
});

test('GitHub menu saves a compact PR-only view without changing the usage panel', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-github-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'github.json');
  const usage = join(dir, 'usage.json');
  writeFileSync(path, '{"language":"zh-TW","showPullRequests":true}');
  writeFileSync(usage, '{"language":"zh-TW","display":"remaining"}');
  const menu = openSettings(path, 'github');
  for (const field of ['language', 'showIssues', 'showNumber', 'showAge']) {
    menu.cursor = menu.rows.findIndex(([key]) => key === field);
    toggleSetting(menu);
  }
  assert.equal(saveSettings(path, menu), true);
  assert.deepEqual(openSettings(path, 'github').draft, {
    language: 'en', showIssues: false, showPullRequests: true, showNumber: false, showAge: false,
  });
  assert.equal(readFileSync(usage, 'utf8'), '{"language":"zh-TW","display":"remaining"}');
});

test('menu drafts leave disk unchanged until save and do not overwrite another open panel', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rex-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'usage.json');
  const original = '{"providers":["codex"],"windows":["5h","7d","30d"]}';
  writeFileSync(path, original);
  const first = openSettings(path, 'usage');
  const second = openSettings(path, 'usage');
  for (const [key, value] of [['display'], ['antigravityGroups', 'Gemini'], ['windows', '5h'], ['showReset']]) {
    first.cursor = first.rows.findIndex(([k, v]) => k === key && v === value);
    toggleSetting(first);
  }
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(saveSettings(path, first), true);
  toggleSetting(second);
  assert.equal(saveSettings(path, second), false);
  const saved = parseSettings(readFileSync(path, 'utf8'), 'usage');
  assert.equal(saved.display, 'remaining');
  assert.equal(saved.showReset, false);
  assert.deepEqual(saved.providers, ['codex']);
  assert.deepEqual(saved.antigravityGroups, ['Claude and GPT']);
  assert.deepEqual(saved.windows, ['7d', '30d']);
});
