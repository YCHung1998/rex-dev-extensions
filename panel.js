const { execFile, spawn } = require('node:child_process');
const { join } = require('node:path');
const { createInterface, emitKeypressEvents } = require('node:readline');
const { PassThrough } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const { stdin, stdout } = process;
const { repository, github } = require('./sources');
const { providers } = require('./providers');
const { labels, readSettingsText, parseSettings, visibleGroups, openSettings, toggleSetting, saveSettings } = require('./settings');

const style = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
const dim = text => style(2, text);
const accent = text => style('1;36', text);
// Never let a title or a model name emit terminal controls or reorder the UI.
const clean = text => String(text).replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, ' ').trim();
const pad = n => String(n).padStart(2, '0');
const clock = date => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

function formatReset(reset, now = Date.now()) {
  if (reset == null || !Number.isFinite(reset)) return '—';
  const diff = reset - now;
  if (diff <= 0) return '0m';
  if (diff < 86_400_000) {
    const mins = Math.floor(diff / 60_000);
    if (mins === 0) return '<1m';
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    return hours ? (rem ? `${hours}h ${rem}m` : `${hours}h`) : `${mins}m`;
  }
  const date = new Date(reset);
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${clock(date)}`;
}

function formatTokens(n) {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (n >= size) return `${(n / size).toFixed(1)}${unit}`;
  }
  return String(n);
}

// Terminal columns a string takes: CJK and full-width characters take two.
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;
const displayWidth = text => [...text].reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0);
const padStartTo = (text, width) => ' '.repeat(Math.max(0, width - displayWidth(text))) + text;

// Quota rows are laid out as: window, bar, percent, reset. The column header uses the same widths.
const PERCENT_WIDTH = 4;
const RESET_WIDTH = 11;
const barSize = (width, config) => Math.max(0, Math.min(width - (config.showReset ? 25 : 12), 32));

// A reset within a day is a countdown; say so ("in 32m"), so it does not read as an elapsed time.
function resetText(reset, now, text) {
  const value = formatReset(reset, now);
  const relative = Number.isFinite(reset) && reset - now > 0 && reset - now < 86_400_000;
  return relative && text ? text.resetIn.replace('{time}', value) : value;
}

// The column names, aligned over the percent and reset columns of quota rows.
function columnHeader(width, config, text) {
  const lead = 6 + (config.showBar ? barSize(width, config) : 0);
  let line = ' '.repeat(lead) + ' ' + padStartTo(config.display === 'used' ? text.usedColumn : text.remainingColumn, PERCENT_WIDTH);
  if (config.showReset) line += '  ' + padStartTo(text.resetColumn, RESET_WIDTH);
  return dim(line);
}

// A Claude window can reset between two loads: once it has, its old percentage is meaningless.
const pastReset = (row, now) => row.clearsAtReset && Number.isFinite(row.reset) && row.reset <= now;

function quota(row, width, config, now = Date.now(), text = null) {
  // Local token counts have no quota to compare against: show the count, not a bar.
  if (row.used == null && Number.isFinite(row.tokens)) {
    return `  ${clean(row.window || '—').padEnd(3)} ${style(36, formatTokens(row.tokens).padStart(6))} ${dim('tok')}`;
  }
  const { window, used, reset } = pastReset(row, now) ? { ...row, used: null, reset: null } : row;
  const value = used == null || config.display === 'used' ? used : 100 - used;
  const percent = value == null ? '—' : `${value}%`;
  // Low remaining and high consumption are the same warning.
  const color = used == null ? 2 : used >= 95 ? 31 : used >= 80 ? 33 : 32;
  let line = `  ${clean(window || '—').padEnd(3)} `;
  if (config.showBar) {
    const size = barSize(width, config);
    const filled = Math.round(size * Math.max(0, Math.min(100, value)) / 100);
    line += value == null ? ' '.repeat(size) : style(color, '█'.repeat(filled)) + dim('░'.repeat(size - filled));
  }
  line += ` ${style(color, percent.padStart(PERCENT_WIDTH))}`;
  if (config.showReset) {
    line += `  ${dim(padStartTo(resetText(reset, now, text), RESET_WIDTH))}`;
  }
  return line;
}

function age(iso, now = Date.now()) {
  const mins = Math.floor((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(mins)) return '';
  const safe = Math.max(0, mins);
  if (safe < 60) return `${safe}m`;
  return safe < 1440 ? `${Math.floor(safe / 60)}h` : `${Math.floor(safe / 1440)}d`;
}

// Plan usage arrives only while Claude Code runs, so say when older data was last updated.
const STALE_MS = 15 * 60_000;

// Date only the rows on screen that still show a value, so a hidden or expired window never
// makes the visible ones look old.
function groupTitle(source, group, text, now = Date.now()) {
  const name = source.id === 'antigravity' ? `${source.name} · ${group.name}` : group.name;
  const observed = (group.rows || [])
    .filter(row => row.used != null && Number.isFinite(row.observed) && !pastReset(row, now))
    .map(row => row.observed);
  if (!observed.length) return name;
  const updated = Math.min(...observed);
  if (now - updated < STALE_MS) return name;
  return `${name} · ${text.updatedAgo.replace('{age}', age(new Date(updated).toISOString(), now))}`;
}

function adjustOffset(pos, offset, slots, total) {
  const maxOffset = Math.max(0, total - slots);
  let next = Math.max(0, Math.min(offset, maxOffset));
  if (pos < next) next = pos;
  else if (pos >= next + slots) next = pos - slots + 1;
  return next;
}

function filterItems(items, query) {
  const term = query.trim().toLowerCase();
  if (!term) return items;
  return items.filter(item => {
    if (String(item.title || '').toLowerCase().includes(term)) return true;
    if (`#${item.number}`.includes(term)) return true;
    const login = item.author?.login;
    if (login && `@${login}`.toLowerCase().includes(term)) return true;
    return Boolean(item.isDraft && 'draft'.includes(term));
  });
}

function formatError(error, source, inbox, text) {
  const detail = `${error?.stderr || ''} ${error?.message || ''}`;
  if (inbox && detail.includes('has disabled issues')) return dim(text.disabled);
  if (error?.code === 'ENOENT') return style(33, `${text.missing} · ${source.hint}`);
  if (error?.killed || error?.code === 'ETIMEDOUT') return style(33, text.timeout);
  if (/not logged in|auth login|authentication|unauthorized|\b401\b/i.test(detail)) {
    return style(33, `${text.authError} · ${source.hint}`);
  }
  if (/could not resolve|network|enotfound|econnrefused|eai_again|dial tcp|timed out/i.test(detail)) {
    return style(33, text.networkError);
  }
  return style(33, `${text.failed} · ${source.hint}`);
}

function createInput(stream, onMouse, escapeCodeTimeout = 50) {
  const keys = new PassThrough();
  const decoder = new StringDecoder('utf8');
  emitKeypressEvents(keys, { escapeCodeTimeout });
  let pending = '';
  stream.on('data', chunk => {
    pending += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    while (pending.length) {
      const idx = pending.indexOf('\x1b[<');
      if (idx === -1) {
        keys.write(pending);
        pending = '';
        break;
      }
      if (idx > 0) {
        keys.write(pending.slice(0, idx));
        pending = pending.slice(idx);
      }
      const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(pending);
      if (match) {
        onMouse({ button: Number(match[1]), col: Number(match[2]), row: Number(match[3]), release: match[4] === 'm' });
        pending = pending.slice(match[0].length);
      } else if (/^\x1b\[<[\d;]*$/.test(pending)) {
        break;
      } else {
        keys.write(pending.slice(0, 3));
        pending = pending.slice(3);
      }
    }
  });
  stream.on('end', () => {
    const rest = pending + decoder.end();
    if (rest) keys.write(rest);
    keys.end();
  });
  return keys;
}

function copyToClipboard(value, done) {
  const child = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
  let finished = false;
  const finish = error => {
    if (finished) return;
    finished = true;
    done(error);
  };
  child.on('error', finish);
  child.stdin.on('error', finish);
  child.on('close', code => finish(code === 0 ? null : new Error(`pbcopy exited ${code}`)));
  child.stdin.end(value);
}

function main(inbox) {
  let controller, watcher, watcherLost = false, targetBlock = '', cwd, repo, problem, menu, timer, noticeTimer;
  let closed = false;
  const panel = inbox ? 'github' : 'usage';
  const path = join(__dirname, `${panel}.json`);
  let config = parseSettings('{}', panel), text = labels[config.language];
  const sources = inbox ? [
    { id: 'showIssues', name: 'Issues', load: signal => github('issue', repo, signal), hint: 'gh auth status' },
    { id: 'showPullRequests', name: 'Pull requests', load: signal => github('pr', repo, signal), hint: 'gh auth status' },
  ] : providers.map(provider => ({ ...provider }));
  let active = 0, scroll = 0, loading = false, updated = '', notice = '', query = '', searching = false;
  const selected = [0, 0], offsets = [0, 0];
  let hitMap = [];
  let lastClick = { time: 0, list: -1, item: -1 };
  const enabled = source => inbox ? config[source.id] : config.providers.includes(source.id);
  const visibleItems = index => filterItems(sources[index].data || [], query);

  function clearNotice() {
    clearTimeout(noticeTimer);
    noticeTimer = null;
    notice = '';
  }

  function flashNotice(message, ms = 2200) {
    clearNotice();
    notice = message;
    draw();
    noticeTimer = setTimeout(() => {
      notice = '';
      draw();
    }, ms);
    noticeTimer.unref?.();
  }

  function applyConfig(next) {
    config = next;
    text = labels[config.language];
    if (inbox && !enabled(sources[active])) active = config.showIssues ? 0 : 1;
  }

  function list(index, slots) {
    const { name, data = [], error } = sources[index];
    const items = visibleItems(index);
    selected[index] = items.length ? Math.max(0, Math.min(items.length - 1, selected[index])) : 0;
    const pos = selected[index];
    const total = query ? String(items.length) : `${data.length}${data.more ? '+' : ''}`;
    const count = items.length ? `${pos + 1}/${total}` : '';
    const heading = `${name}  ${count}`;
    const rows = [{ text: active === index ? ` ${accent('▸ ' + heading)}` : `   ${dim(heading)}`, hit: { kind: 'heading', list: index } }];
    if (!items.length) {
      const emptyText = error || dim(loading ? text.loading : (query && data.length ? text.noMatches : text.noItems));
      rows.push({ text: `   ${emptyText}`, hit: { kind: 'heading', list: index } });
      return rows;
    }
    if (error) rows.push({ text: `   ${error}`, hit: { kind: 'heading', list: index } });
    const hasMeta = config.showNumber || config.showAuthor || config.showAge;
    const visibleSlots = Math.max(1, slots - (error ? 1 : 0));
    offsets[index] = adjustOffset(pos, offsets[index], visibleSlots, items.length);
    const start = offsets[index];
    for (let i = start; i < Math.min(start + visibleSlots, items.length); i++) {
      const item = items[i];
      const title = clean(item.title);
      const chosen = active === index && i === pos;
      const prefix = !hasMeta && item.isDraft ? `${dim('[Draft]')} ` : '';
      const hit = { kind: 'item', list: index, item: i };
      rows.push({ text: chosen ? ` ${accent('›')} ${prefix}${style(1, title)}` : `   ${prefix}${title}`, hit });
      if (hasMeta) {
        const parts = [];
        if (config.showNumber) parts.push(`#${item.number}`);
        if (item.isDraft) parts.push('Draft');
        if (config.showAuthor && item.author?.login) parts.push(`@${clean(item.author.login)}`);
        if (config.showAge) {
          const itemAge = age(item.updatedAt);
          if (itemAge) parts.push(itemAge);
        }
        if (parts.length) rows.push({ text: `   ${dim(parts.join(' · '))}`, hit });
      }
    }
    return rows;
  }

  function githubRows(height) {
    if (!config.showIssues && !config.showPullRequests) return [{ text: ` ${dim(text.noLists)}` }];
    const itemHeight = config.showNumber || config.showAuthor || config.showAge ? 2 : 1;
    if (!config.showIssues || !config.showPullRequests || height < 2 + 2 * itemHeight) {
      return list(active, Math.max(1, Math.floor((height - 1) / itemHeight)));
    }
    // Show both lists, lending any unused rows to the longer list.
    const slots = Math.floor((height - 2) / itemHeight);
    const [issues, prs] = sources.map((_, i) => Math.max(1, visibleItems(i).length));
    const bottom = Math.min(prs, Math.max(slots - issues, Math.floor(slots / 2)));
    return [...list(0, slots - bottom), ...list(1, bottom)];
  }

  function usageRows() {
    const rows = [];
    let withColumns = false;
    for (const source of sources) {
      if (!enabled(source)) continue;
      if (!source.data) {
        rows.push({ text: ` ${accent(source.name)}` }, { text: `  ${source.error || dim(text.loading)}` });
        continue;
      }
      const groups = visibleGroups(source.data, source.id, config);
      for (const group of groups) {
        rows.push({ text: ` ${accent(clean(groupTitle(source, group, text)))}` });
        for (const row of group.rows) {
          if (!Number.isFinite(row.tokens)) withColumns = true;
          rows.push({ text: quota(row, stdout.columns, config, Date.now(), text) });
        }
      }
      if (source.error && groups.length) rows.push({ text: `  ${source.error}` });
    }
    if (!rows.length) return [{ text: ` ${dim(text.empty)}` }];
    return withColumns ? [{ text: columnHeader(stdout.columns, config, text) }, ...rows] : rows;
  }

  function drawSettings(height) {
    const { draft, rows, cursor } = menu;
    const t = labels[draft.language];
    const lines = [` ${style(1, inbox ? t.githubSettings : t.settings)}  ${dim(`${cursor + 1}/${rows.length}`)}`];
    hitMap = [null, null];
    const start = Math.max(0, cursor - height + 1);
    for (let i = start; i < Math.min(start + height, rows.length); i++) {
      const [key, value] = rows[i];
      let item;
      if (key === 'language') item = `‹ ${t.language} ›`;
      else if (key === 'display') item = `‹ ${t[draft.display]} ›`;
      else {
        const checked = value ? !draft[key] || draft[key].includes(value) : draft[key];
        const label = key === 'providers' ? sources.find(s => s.id === value).name : value || t[key];
        const indent = key === 'antigravityGroups' ? '  ' : '';
        item = `${indent}[${checked ? 'x' : ' '}] ${clean(label)}`;
      }
      const inactive = key === 'antigravityGroups' && !draft.providers.includes('antigravity');
      if (i === cursor) lines.push(inactive ? ` ${accent('›')} ${dim(item)}` : ` ${accent('› ' + item)}`);
      else lines.push(`   ${inactive ? dim(item) : item}`);
      hitMap[lines.length] = { kind: 'setting', index: i };
    }
    paint(lines, notice || dim(stdout.columns < 38 ? t.compactControls : t.controls));
  }

  function draw() {
    if (closed) return;
    const height = Math.max(1, stdout.rows - 2);
    if (menu) return drawSettings(height);
    const rows = problem ? [{ text: ` ${style(33, problem)}` }] : inbox ? githubRows(height) : usageRows();
    scroll = Math.min(Math.max(0, scroll), Math.max(0, rows.length - height));
    let title = inbox ? `GitHub  /  ${repo || text.project}` : text.usageTitle;
    if (inbox && repo && title.length >= stdout.columns) {
      title = repo.length < stdout.columns ? repo : `…${repo.slice(2 - stdout.columns)}`;
    }
    const narrow = stdout.columns < 38;
    const wide = stdout.columns >= 52;
    let keys = rows.length > height ? (narrow ? '↑↓' : text.scroll) : '';
    if (inbox && repo && enabled(sources[active])) {
      const tabs = config.showIssues && config.showPullRequests;
      keys = narrow
        ? `${tabs ? 'Tab ' : ''}↑↓ ↵ /`
        : `${tabs ? text.switch + '  ' : ''}↑↓  ${text.open}${wide ? `  ${text.searchHint}  y/c` : '  /'}`;
    }
    const actions = `${text.shortcut}  ${narrow || (inbox && keys) ? 'r/q' : text.keys}`;
    const footer = searching
      ? `${accent('/')}${clean(query)}${accent('█')}  ${dim(text.searchControls)}`
      : notice || dim(`${keys}  ${actions}`.trim());
    const filterTag = inbox && query && !searching ? `  ${style(36, `[/${clean(query)}]`)}` : '';
    const headerLen = title.length + (filterTag ? clean(query).length + 5 : 0);
    const stamp = inbox && headerLen + 10 > stdout.columns ? '' : `  ${dim(loading ? text.updating : updated)}`;
    const slice = rows.slice(scroll, scroll + height);
    hitMap = [null, null];
    const lines = [` ${style(1, title)}${filterTag}${stamp}`];
    for (const row of slice) {
      lines.push(row.text);
      hitMap[lines.length] = row.hit || null;
    }
    paint(lines, footer);
  }

  function paint(lines, footer) {
    // Synchronized output + per-line clear prevents flicker and keeps CJK rows single-line.
    let frame = '\x1b[?2026h\x1b[H';
    const bodyRows = Math.max(1, stdout.rows - 1);
    for (let i = 0; i < bodyRows; i++) {
      frame += `\x1b[${i + 1};1H${lines[i] ?? ''}\x1b[K`;
    }
    frame += `\x1b[${stdout.rows};1H ${footer}\x1b[K\x1b[?2026l`;
    stdout.write(frame);
  }

  function clearLists() {
    active = config.showIssues ? 0 : 1;
    selected.fill(0);
    offsets.fill(0);
    query = '';
    searching = false;
    for (const source of sources) {
      source.data = [];
      source.error = null;
    }
  }

  async function refresh(directory = cwd) {
    // A directory event must not get lost while the settings menu is open.
    if ((menu || loading) && directory === cwd) return;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    loading = true;
    problem = '';
    clearNotice();
    if (inbox && directory !== cwd) {
      cwd = directory;
      repo = null;
      updated = '';
      clearLists();
      draw();
    }
    try {
      applyConfig(parseSettings(readSettingsText(path), panel));
    } catch (error) {
      const key = error instanceof SyntaxError ? 'JSON' : error.code || clean(error.message);
      problem = `${panel}.json · ${text.invalid}: ${key}`;
      loading = false;
      return draw();
    }
    if (inbox) {
      let next;
      try {
        next = await repository(cwd, signal);
      } catch (error) {
        if (signal.aborted) return;
        problem = error.code === 128 ? text.notGit : text.remoteError;
      }
      if (signal.aborted) return;
      if (repo !== next) {
        updated = '';
        clearLists();
      }
      repo = next;
      if (!repo) problem ||= text.noRepo;
    }
    if (problem) {
      loading = false;
      return draw();
    }
    draw();
    let anySucceeded = false;
    await Promise.all(sources.map(async (source, index) => {
      if (!enabled(source)) return;
      try {
        const data = await source.load(signal);
        if (signal.aborted) return;
        if (inbox) {
          const url = visibleItems(index)[selected[index]]?.url;
          source.data = data;
          const nextItems = visibleItems(index);
          selected[index] = Math.max(0, nextItems.findIndex(item => item.url === url));
        } else {
          source.data = data;
        }
        source.error = null;
        anySucceeded = true;
      } catch (error) {
        if (signal.aborted) return;
        if (inbox && error.stderr?.includes('has disabled issues')) source.data = [];
        source.error = formatError(error, source, inbox, text);
      }
      draw();
    }));
    if (signal.aborted) return;
    loading = false;
    if (anySucceeded || !updated) updated = clock(new Date());
    draw();
  }

  function openItem(item) {
    const url = item?.url;
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+$/.test(url)) return;
    execFile('open', [url], error => {
      if (error) flashNotice(style(33, text.linkError));
    });
  }

  function copyItem(value, label) {
    copyToClipboard(value, error => {
      flashNotice(error ? style(33, text.copyError) : dim(label));
    });
  }

  function unfocus() {
    if (!process.env.REX_BLOCK) return;
    const args = ['do', '-b', process.env.REX_BLOCK, join(__dirname, 'rex-dev-panels.lua'), 'unfocus=true'];
    if (targetBlock) args.push(`target=${targetBlock}`);
    execFile('rex', args, () => {});
  }

  function settingsKey(name, delta) {
    if (!menu) {
      try {
        menu = openSettings(path, panel);
      } catch {
        notice = style(33, `${panel}.json · ${text.invalid}`);
      }
    } else if (['escape', 'q', 's'].includes(name)) {
      menu = null;
    } else if (name === 'return' || name === 'enter') {
      const t = labels[menu.draft.language];
      try {
        if (!saveSettings(path, menu)) notice = style(33, t.conflict);
      } catch {
        notice = style(33, `${t.saveError} ${panel}.json`);
      }
      if (notice) return draw();
      const previous = config;
      applyConfig(menu.draft);
      menu = null;
      scroll = 0;
      if (problem || sources.some(s => enabled(s) && (!s.data || s.error || (inbox && !previous[s.id])))) {
        loading = false;
        return refresh();
      }
    } else if (['space', 'left', 'right'].includes(name)) {
      toggleSetting(menu);
    } else {
      menu.cursor = Math.max(0, Math.min(menu.rows.length - 1, menu.cursor + delta));
    }
    draw();
  }

  function startTimer() {
    clearInterval(timer);
    timer = setInterval(refresh, 120_000);
  }

  function startWatcher() {
    watcherLost = false;
    problem = '';
    watcher?.kill();
    const child = spawn('rex', ['do', '-b', process.env.REX_BLOCK, join(__dirname, 'rex-dev-panels.lua'), 'follow=true', '--fail-fast'],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    watcher = child;
    createInterface({ input: child.stdout }).on('line', line => {
      if (closed || watcher !== child) return;
      if (line.startsWith('{')) {
        const msg = JSON.parse(line);
        if (msg.target) targetBlock = msg.target;
        if (msg.cwd !== cwd) refresh(msg.cwd);
      } else if (line.startsWith('"')) {
        refresh(JSON.parse(line));
      }
    });
    function disconnected() {
      if (closed || watcher !== child) return;
      watcher = null;
      watcherLost = true;
      controller?.abort();
      controller = null;
      cwd = repo = null;
      loading = false;
      clearLists();
      clearInterval(timer);
      problem = text.watchError;
      draw();
    }
    child.on('error', disconnected);
    child.on('exit', disconnected);
    startTimer();
    draw();
  }

  function onMouse({ button, row, release }) {
    if (release) return;
    clearNotice();
    if (button === 64 || button === 65) {
      const step = button === 64 ? -1 : 1;
      if (menu) {
        menu.cursor = Math.max(0, Math.min(menu.rows.length - 1, menu.cursor + step));
      } else if (inbox) {
        if (problem || !enabled(sources[active])) return;
        const target = hitMap[row]?.list ?? active;
        if (enabled(sources[target])) active = target;
        const items = visibleItems(active);
        selected[active] = Math.max(0, Math.min(items.length - 1, selected[active] + step));
      } else {
        scroll += step;
      }
      return draw();
    }
    if (button !== 0) return;
    const hit = hitMap[row];
    if (!hit) return;
    if (menu && hit.kind === 'setting') {
      menu.cursor = hit.index;
      toggleSetting(menu);
      return draw();
    }
    if (!menu && inbox && !problem) {
      if (searching) searching = false;
      if (hit.kind === 'heading' && enabled(sources[hit.list])) {
        active = hit.list;
        return draw();
      }
      if (hit.kind === 'item' && enabled(sources[hit.list])) {
        const now = Date.now();
        const isDouble = lastClick.list === hit.list && lastClick.item === hit.item && now - lastClick.time < 400;
        lastClick = { time: isDouble ? 0 : now, list: hit.list, item: hit.item };
        active = hit.list;
        selected[hit.list] = hit.item;
        draw();
        if (isDouble) openItem(visibleItems(hit.list)[hit.item]);
      }
    }
  }

  function quit() {
    if (closed) return;
    closed = true;
    clearNotice();
    controller?.abort();
    watcher?.kill();
    clearInterval(timer);
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write('\x1b[?1006l\x1b[?1000l\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l');
  }

  stdout.write('\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h');
  stdin.setRawMode(true);
  const input = createInput(stdin, onMouse);
  input.on('keypress', (ch, key = {}) => {
    const name = key.name;
    if (key.ctrl && name === 'c') return quit();
    if (searching) {
      if (name === 'escape') {
        searching = false;
        query = '';
        offsets.fill(0);
        selected.fill(0);
      } else if (name === 'return' || name === 'enter') {
        searching = false;
      } else if (name === 'backspace') {
        query = query.slice(0, -1);
        offsets.fill(0);
        selected.fill(0);
      } else if (key.ctrl && name === 'u') {
        query = '';
        offsets.fill(0);
        selected.fill(0);
      } else if (ch && !key.ctrl && !key.meta && ch >= ' ') {
        query += ch;
        offsets.fill(0);
        selected.fill(0);
      }
      return draw();
    }
    clearNotice();
    const page = Math.max(1, Math.floor((stdout.rows - 4) / 2));
    const delta = ['down', 'j'].includes(name) ? 1
      : ['up', 'k'].includes(name) ? -1
        : name === 'pagedown' ? page
          : name === 'pageup' ? -page : 0;
    if (menu || name === 's') return settingsKey(name, delta);
    if (name === 'q') return quit();
    if (name === 'escape') {
      if (inbox && query) {
        query = '';
        offsets.fill(0);
        selected.fill(0);
        return draw();
      }
      return unfocus();
    }
    if (name === 'r') return watcherLost ? startWatcher() : refresh();
    if (inbox) {
      if (problem || !enabled(sources[active])) return draw();
      if (ch === '/') {
        searching = true;
        return draw();
      }
      if (['tab', 'left', 'right'].includes(name) && enabled(sources[1 - active])) active = 1 - active;
      const items = visibleItems(active);
      if (ch === 'g') selected[active] = 0;
      else if (ch === 'G') selected[active] = Math.max(0, items.length - 1);
      else selected[active] = Math.max(0, Math.min(items.length - 1, selected[active] + delta));
      const item = items[selected[active]];
      if (name === 'return' || name === 'enter') openItem(item);
      if (ch === 'y' && item?.url) copyItem(item.url, `${text.copiedUrl} #${item.number}`);
      if (ch === 'c' && item?.number != null) copyItem(`#${item.number}`, `${text.copiedNumber} #${item.number}`);
    } else scroll += delta;
    draw();
  });
  stdout.on('resize', draw);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, quit);
  if (inbox && process.env.REX_BLOCK) startWatcher();
  else {
    startTimer();
    refresh(inbox ? process.cwd() : undefined);
  }
}

if (require.main === module) main(process.argv[2] === 'rex-dev-github');
module.exports = { clean, formatReset, formatTokens, groupTitle, quota, columnHeader, displayWidth, adjustOffset, filterItems, formatError, createInput };
