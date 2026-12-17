const test = require('node:test');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PassThrough } = require('node:stream');
const { codexGroups, agyGroups, repository } = require('../sources');
const { clean, formatReset, formatTokens, groupTitle, quota, columnHeader, displayWidth, adjustOffset, filterItems, formatError, createInput } = require('../panel');
const { planGroups } = require('../claude');
const { labels, defaultLanguage, openSettings, parseSettings, saveSettings, toggleSetting, visibleGroups } = require('../settings');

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
  const now = Date.parse('2026-12-15T00:00:00Z');
  const row = { window: '5h', used: 25, reset: 1797908813000 };
  const render = options => stripVTControlCharacters(quota(row, 28, parseSettings(JSON.stringify(options), 'usage'), now));
  assert.match(render({ display: 'remaining', showReset: false }), /█{12}░{4} +75%$/);
  assert.match(render({ display: 'used', showBar: false }), /^ +5h +25% +\d\d\/\d\d \d\d:\d\d$/);
  const missing = quota({ window: '', used: null, reset: null }, 28, parseSettings('{}', 'usage'), now);
  assert.match(missing, /\x1b\[2m +—\x1b\[0m/);
  assert.match(stripVTControlCharacters(missing), /^  — /);
});

test('reset times show a relative countdown under 24h and date/time beyond 24h', () => {
  const now = Date.parse('2026-12-15T10:00:00Z');
  assert.equal(formatReset(null, now), '—');
  assert.equal(formatReset(now - 5000, now), '0m');
  assert.equal(formatReset(now + 30_000, now), '<1m');
  assert.equal(formatReset(now + 45 * 60_000, now), '45m');
  assert.equal(formatReset(now + 120 * 60_000, now), '2h');
  assert.equal(formatReset(now + 135 * 60_000, now), '2h 15m');
  assert.match(formatReset(now + 48 * 3600_000, now), /^\d\d\/\d\d \d\d:\d\d$/);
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
  for (const field of ['language', 'showIssues', 'showNumber', 'showAuthor', 'showAge']) {
    menu.cursor = menu.rows.findIndex(([key]) => key === field);
    toggleSetting(menu);
  }
  assert.equal(saveSettings(path, menu), true);
  assert.deepEqual(openSettings(path, 'github').draft, {
    language: 'en', showIssues: false, showPullRequests: true, showNumber: false, showAuthor: false, showAge: false,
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

test('viewport scrolling keeps selection steady inside the window and scrolls at edges', () => {
  assert.equal(adjustOffset(2, 0, 5, 10), 0);
  assert.equal(adjustOffset(5, 0, 5, 10), 1);
  assert.equal(adjustOffset(4, 3, 5, 10), 3);
  assert.equal(adjustOffset(2, 3, 5, 10), 2);
  assert.equal(adjustOffset(1, 5, 5, 3), 0);
});

test('GitHub filter matches title, number, author and draft status', () => {
  const items = [
    { number: 12, title: 'Fix terminal flicker', author: { login: 'alice' }, isDraft: false },
    { number: 45, title: 'WIP sidebar search', author: { login: 'bob' }, isDraft: true },
  ];
  assert.deepEqual(filterItems(items, '').map(i => i.number), [12, 45]);
  assert.deepEqual(filterItems(items, 'FLICKER').map(i => i.number), [12]);
  assert.deepEqual(filterItems(items, '#45').map(i => i.number), [45]);
  assert.deepEqual(filterItems(items, '@ali').map(i => i.number), [12]);
  assert.deepEqual(filterItems(items, 'draft').map(i => i.number), [45]);
});

test('error formatting distinguishes timeout, auth, network, missing CLI and disabled issues', () => {
  const source = { hint: 'gh auth status' };
  const t = labels.en;
  assert.match(stripVTControlCharacters(formatError({ stderr: 'has disabled issues' }, source, true, t)), /Issues disabled/);
  assert.match(stripVTControlCharacters(formatError({ code: 'ENOENT' }, source, true, t)), /Command not found · gh auth status/);
  assert.match(stripVTControlCharacters(formatError({ code: 'ETIMEDOUT' }, source, false, t)), /Timed out/);
  assert.match(stripVTControlCharacters(formatError({ stderr: 'To get started with GitHub CLI, please run: gh auth login' }, source, true, t)), /Not signed in · gh auth status/);
  assert.match(stripVTControlCharacters(formatError({ stderr: 'dial tcp: lookup api.github.com: no such host (ENOTFOUND)' }, source, true, t)), /Network error/);
});

test('SGR mouse sequences are parsed cleanly without leaking into keypress events', async () => {
  const raw = new PassThrough();
  const mouse = [];
  const keys = [];
  const input = createInput(raw, event => mouse.push(event), 10);
  const done = new Promise(resolve => {
    input.on('keypress', (ch, key) => {
      const name = key?.name || ch;
      keys.push(name);
      if (name === 'escape') resolve();
    });
  });
  raw.write('\x1b[<0;12;4M\x1b[<0;12;');
  raw.write('4m\x1b[<64;8;2Mj\x1b[A\x1b');
  await done;
  assert.deepEqual(mouse, [
    { button: 0, col: 12, row: 4, release: false },
    { button: 0, col: 12, row: 4, release: true },
    { button: 64, col: 8, row: 2, release: false },
  ]);
  assert.deepEqual(keys, ['j', 'up', 'escape']);
});

test('defaultLanguage follows system locale environment variables', () => {
  assert.equal(defaultLanguage({ LC_ALL: 'zh_TW.UTF-8' }), 'zh-TW');
  assert.equal(defaultLanguage({ LANG: 'zh-Hant-TW' }), 'zh-TW');
  assert.equal(defaultLanguage({ LANG: 'en_US.UTF-8' }), 'en');
  assert.equal(defaultLanguage({ LC_ALL: 'ja_JP.UTF-8' }), 'en');
});

const { providers } = require('../providers');

test('every registered provider is a valid setting with its own menu row', () => {
  const ids = providers.map(p => p.id);
  assert.deepEqual(parseSettings(JSON.stringify({ providers: ids }), 'usage').providers, ids);
  const dir = mkdtempSync(join(tmpdir(), 'rex-dev-providers-'));
  const { rows } = openSettings(join(dir, 'usage.json'), 'usage');
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(rows.filter(([key]) => key === 'providers').map(([, id]) => id), ids);
  // Antigravity's model groups stay directly under Antigravity, whatever comes after it.
  const antigravity = rows.findIndex(([key, id]) => key === 'providers' && id === 'antigravity');
  assert.equal(rows[antigravity + 1][0], 'antigravityGroups');
});

test('token rows show a compact count instead of a percentage bar or reset time', () => {
  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1_260), '1.3K');
  assert.equal(formatTokens(48_000_000), '48.0M');
  assert.equal(formatTokens(2_100_000_000), '2.1B');
  const config = parseSettings('{}', 'usage');
  const row = stripVTControlCharacters(quota({ window: '5h', tokens: 1_234_567 }, 28, config));
  assert.match(row, /^  5h +1\.2M tok$/);
  assert.doesNotMatch(row, /[█░%]/);
});

test('plan usage older than 15 minutes says when it was last updated', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const claude = { id: 'claude', name: 'Claude Code' };
  const group = minutes => ({ name: 'Claude Code', rows: [{ window: '5h', used: 7, reset: now + 3600_000, observed: now - minutes * 60_000, clearsAtReset: true }] });
  assert.equal(groupTitle(claude, group(5), labels.en, now), 'Claude Code');
  assert.equal(groupTitle(claude, group(40), labels.en, now), 'Claude Code · data from 40m ago');
  assert.equal(groupTitle(claude, group(180), labels['zh-TW'], now), 'Claude Code · 3h 前的資料');
  assert.equal(groupTitle({ id: 'antigravity', name: 'Antigravity' }, { name: 'Gemini', rows: [] }, labels.en, now), 'Antigravity · Gemini');
});

test('B5: the age comes only from percentages on screen, not hidden or expired windows', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const claude = { id: 'claude', name: 'Claude Code' };
  const data = { windows: {
    five_hour: { used_percentage: 7, resets_at: now / 1000 + 3600, observed_at: now - 60_000 },
    seven_day: { used_percentage: 60, resets_at: now / 1000 + 86_400, observed_at: now - 40 * 60_000 },
  } };
  const groups = planGroups(data, now);
  const title = windows => {
    const [group] = visibleGroups(groups, 'claude', parseSettings(JSON.stringify({ windows }), 'usage'));
    return groupTitle(claude, group, labels.en, now);
  };
  assert.equal(title(['5h']), 'Claude Code');
  assert.equal(title(['7d']), 'Claude Code · data from 40m ago');
  assert.equal(title(['5h', '7d']), 'Claude Code · data from 40m ago');
  // An old window that has since reset shows a dash and no longer dates the group.
  const fresh = { windows: {
    five_hour: { used_percentage: 7, resets_at: now / 1000 + 60, observed_at: now - 50 * 60_000 },
    seven_day: { used_percentage: 60, resets_at: now / 1000 + 86_400, observed_at: now - 60_000 },
  } };
  const [group] = planGroups(fresh, now);
  assert.equal(groupTitle(claude, group, labels.en, now), 'Claude Code · data from 50m ago');
  assert.equal(groupTitle(claude, group, labels.en, now + 120_000), 'Claude Code');
});

test('B3: a Claude window that resets after loading is drawn as a dash, in used and remaining mode', () => {
  const loaded = Date.parse('2026-12-17T11:59:00Z');
  const reset = Date.parse('2026-12-17T12:00:00Z');
  const data = { windows: { five_hour: { used_percentage: 95, resets_at: reset / 1000, observed_at: loaded } } };
  const [row] = planGroups(data, loaded)[0].rows; // loaded a minute before reset, never reloaded
  for (const display of ['used', 'remaining']) {
    const config = parseSettings(JSON.stringify({ display }), 'usage');
    assert.match(stripVTControlCharacters(quota(row, 40, config, loaded)), display === 'used' ? /95%/ : /5%/);
    for (const now of [reset, reset + 60_000]) {
      const line = stripVTControlCharacters(quota(row, 40, config, now));
      assert.doesNotMatch(line, /\d+%|█|0m/, `${display} at ${now - reset}ms`);
      assert.match(line, /—/);
    }
  }
  // Codex and Antigravity rows are unchanged: they refresh with each load.
  const codex = { window: '5h', used: 95, reset };
  assert.match(stripVTControlCharacters(quota(codex, 40, parseSettings('{}', 'usage'), reset + 60_000)), /95%/);
});

test('column names sit right above the percent and reset columns, in any language and layout', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const rows = [{ window: '5h', used: 30, reset: now + 32 * 60_000 }, { window: '7d', used: 64, reset: now + 30 * 3600_000 }];
  for (const language of ['zh-TW', 'en']) {
    for (const options of [{}, { display: 'remaining' }, { showBar: false }, { showReset: false }, { showBar: false, showReset: false }]) {
      for (const width of [30, 44, 80]) {
        const config = parseSettings(JSON.stringify({ language, ...options }), 'usage');
        const header = stripVTControlCharacters(columnHeader(width, config, labels[language]));
        for (const row of rows) {
          const line = stripVTControlCharacters(quota(row, width, config, now, labels[language]));
          const percentEnd = line.indexOf('%') + 1;
          const name = config.display === 'used' ? labels[language].usedColumn : labels[language].remainingColumn;
          const at = `${language} ${JSON.stringify(options)} width ${width}`;
          assert.equal(displayWidth(header.slice(0, header.indexOf(name) + name.length)), percentEnd, at);
          if (config.showReset) assert.equal(displayWidth(header), displayWidth(line), at);
        }
      }
    }
  }
});

test('a reset within a day reads as a countdown; later resets keep their date', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const config = parseSettings('{}', 'usage');
  const render = (reset, text) => stripVTControlCharacters(quota({ window: '5h', used: 30, reset }, 44, config, now, text));
  assert.match(render(now + 32 * 60_000, labels['zh-TW']), /32m 後$/);
  assert.match(render(now + 88 * 60_000, labels.en), /in 1h 28m$/);
  assert.match(render(now + 30 * 3600_000, labels.en), /\d\d\/\d\d \d\d:\d\d$/);
  assert.match(render(now + 32 * 60_000), / 32m$/); // without labels, as before
});
