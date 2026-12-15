const { execFile, spawn } = require('node:child_process');
const { join } = require('node:path');
const { createInterface, emitKeypressEvents } = require('node:readline');
const { stdin, stdout } = process;
const { repository, github, codex, antigravity } = require('./sources');
const { labels, readSettingsText, parseSettings, visibleGroups, openSettings, toggleSetting, saveSettings } = require('./settings');

const style = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
const dim = text => style(2, text);
const accent = text => style('1;36', text);
// Never let a title or a model name emit terminal controls or reorder the UI.
const clean = text => String(text).replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, ' ').trim();
const pad = n => String(n).padStart(2, '0');
const clock = date => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

function quota({ window, used, reset }, width, config) {
  const value = used == null || config.display === 'used' ? used : 100 - used;
  const percent = value == null ? '—' : `${value}%`;
  // Low remaining and high consumption are the same warning.
  const color = used >= 95 ? 31 : used >= 80 ? 33 : 32;
  let row = `  ${clean(window).padEnd(3)} `;
  if (config.showBar) {
    const size = Math.max(0, Math.min(width - (config.showReset ? 25 : 12), 32));
    const filled = Math.round(size * Math.max(0, Math.min(100, value)) / 100);
    row += value == null ? ' '.repeat(size) : style(color, '█'.repeat(filled)) + dim('░'.repeat(size - filled));
  }
  row += ` ${style(color, percent.padStart(4))}`;
  if (config.showReset) {
    const date = reset && new Date(reset);
    const when = date ? `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${clock(date)}` : '—';
    row += `  ${dim(when.padStart(11))}`;
  }
  return row;
}

function age(iso) {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 60) return `${mins}m`;
  return mins < 1440 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 1440)}d`;
}

function main(inbox) {
  let controller, watcher, cwd, repo, problem, menu;
  const panel = inbox ? 'github' : 'usage';
  const path = join(__dirname, `${panel}.json`);
  let config = parseSettings('{}', panel), text = labels[config.language];
  const sources = inbox ? [
    { id: 'showIssues', name: 'Issues', load: signal => github('issue', repo, signal), hint: 'gh auth status' },
    { id: 'showPullRequests', name: 'Pull requests', load: signal => github('pr', repo, signal), hint: 'gh auth status' },
  ] : [
    { id: 'codex', name: 'Codex', load: codex, hint: 'codex login status' },
    { id: 'antigravity', name: 'Antigravity', load: antigravity, hint: 'agy usage' },
  ];
  let active = 0, scroll = 0, loading = false, updated = '', notice = '';
  const selected = [0, 0];
  const enabled = source => inbox ? config[source.id] : config.providers.includes(source.id);

  function applyConfig(next) {
    config = next;
    text = labels[config.language];
    if (inbox && !enabled(sources[active])) active = config.showIssues ? 0 : 1;
  }

  function list(index, slots) {
    const { name, data = [], error } = sources[index];
    const pos = selected[index];
    const count = data.length ? `${pos + 1}/${data.length}` : '';
    const heading = `${name}  ${count}`;
    const rows = [active === index ? ` ${accent('▸ ' + heading)}` : `   ${dim(heading)}`];
    if (!data.length) rows.push(`   ${error || dim(loading ? text.loading : text.noItems)}`);
    const start = Math.max(0, pos - slots + 1);
    for (let i = start; i < Math.min(start + slots, data.length); i++) {
      const item = data[i];
      const title = clean(item.title);
      const chosen = active === index && i === pos;
      rows.push(chosen ? ` ${accent('›')} ${style(1, title)}` : `   ${title}`);
      const number = config.showNumber ? `#${item.number}` : '';
      const updated = config.showAge ? age(item.updatedAt) : '';
      if (number || updated) rows.push(`   ${dim(number && updated ? `${number} · ${updated}` : number || updated)}`);
    }
    return rows;
  }

  function githubRows(height) {
    if (!config.showIssues && !config.showPullRequests) return [` ${dim(text.noLists)}`];
    const itemHeight = config.showNumber || config.showAge ? 2 : 1;
    if (!config.showIssues || !config.showPullRequests || height < 2 + 2 * itemHeight) {
      return list(active, Math.max(1, Math.floor((height - 1) / itemHeight)));
    }
    // Show both lists, lending any unused rows to the longer list.
    const slots = Math.floor((height - 2) / itemHeight);
    const [issues, prs] = sources.map(s => Math.max(1, s.data?.length || 0));
    const bottom = Math.min(prs, Math.max(slots - issues, Math.floor(slots / 2)));
    return [...list(0, slots - bottom), ...list(1, bottom)];
  }

  function usageRows() {
    const rows = [];
    for (const source of sources) {
      if (!enabled(source)) continue;
      if (!source.data) rows.push(` ${accent(source.name)}`, `  ${source.error || dim(text.loading)}`);
      else for (const group of visibleGroups(source.data, source.id, config)) {
        const name = source.id === 'antigravity' ? `${source.name} · ${group.name}` : group.name;
        rows.push(` ${accent(clean(name))}`);
        for (const row of group.rows) rows.push(quota(row, stdout.columns, config));
      }
    }
    return rows.length ? rows : [` ${dim(text.empty)}`];
  }

  function drawSettings(height) {
    const { draft, rows, cursor } = menu;
    const t = labels[draft.language];
    const lines = [` ${style(1, inbox ? t.githubSettings : t.settings)}  ${dim(`${cursor + 1}/${rows.length}`)}`];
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
      lines.push(i === cursor ? ` ${accent('› ' + item)}` : `   ${item}`);
    }
    paint(lines, notice || dim(stdout.columns < 38 ? t.compactControls : t.controls));
  }

  function draw() {
    if (controller?.signal.aborted) return;
    const height = Math.max(1, stdout.rows - 2);
    if (menu) return drawSettings(height);
    const rows = problem ? [` ${style(33, problem)}`] : inbox ? githubRows(height) : usageRows();
    scroll = Math.min(Math.max(0, scroll), Math.max(0, rows.length - height));
    let title = inbox ? `GitHub  /  ${repo || text.project}` : text[config.display] + (config.showReset ? ` · ${text.reset}` : '');
    if (inbox && repo && title.length >= stdout.columns) {
      title = repo.length < stdout.columns ? repo : `…${repo.slice(2 - stdout.columns)}`;
    }
    const narrow = stdout.columns < 38;
    let keys = rows.length > height ? (narrow ? '↑↓' : text.scroll) : '';
    if (inbox && repo && enabled(sources[active])) {
      const tabs = config.showIssues && config.showPullRequests;
      keys = narrow ? (tabs ? 'Tab ↑↓ ↵' : '↑↓ ↵') : `${tabs ? text.switch + '  ' : ''}↑↓  ${text.open}`;
    }
    const actions = `${text.shortcut}  ${narrow || (inbox && keys) ? 'r/q' : text.keys}`;
    const footer = notice || dim(`${keys}  ${actions}`.trim());
    const stamp = inbox && title.length + 10 > stdout.columns ? '' : `  ${dim(loading ? text.updating : updated)}`;
    const lines = [` ${style(1, title)}${stamp}`, ...rows.slice(scroll, scroll + height)];
    paint(lines, footer);
  }

  function paint(lines, footer) {
    // Position rows independently with wrapping off: even wide CJK titles stay on one line.
    let frame = '\x1b[H\x1b[2J';
    lines.forEach((line, i) => { frame += `\x1b[${i + 1};1H${line}`; });
    stdout.write(`${frame}\x1b[${stdout.rows};1H ${footer}`);
  }

  function clearLists() {
    active = config.showIssues ? 0 : 1;
    selected.fill(0);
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
    updated = problem = notice = '';
    if (inbox && directory !== cwd) {
      cwd = directory;
      repo = null;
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
      if (repo !== next) clearLists();
      repo = next;
      if (!repo) problem ||= text.noRepo;
    } else {
      for (const source of sources) {
        source.data = null;
        source.error = null;
      }
    }
    if (problem) {
      loading = false;
      return draw();
    }
    draw();
    await Promise.all(sources.map(async (source, index) => {
      if (!enabled(source)) return;
      try {
        const data = await source.load(signal);
        if (signal.aborted) return;
        if (inbox) {
          const url = source.data?.[selected[index]]?.url;
          selected[index] = Math.max(0, data.findIndex(item => item.url === url));
        }
        source.data = data;
        source.error = null;
      } catch (error) {
        if (signal.aborted) return;
        source.data = inbox ? [] : null;
        source.error = inbox && error.stderr?.includes('has disabled issues')
          ? dim(text.disabled)
          : style(33, `${error.code === 'ENOENT' ? text.missing : text.failed} · ${source.hint}`);
      }
      draw();
    }));
    if (signal.aborted) return;
    loading = false;
    updated = clock(new Date());
    draw();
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

  function quit() {
    controller?.abort();
    watcher?.kill();
    clearInterval(timer);
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write('\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l');
  }

  stdout.write('\x1b[?1049h\x1b[?25l\x1b[?7l');
  stdin.setRawMode(true);
  emitKeypressEvents(stdin);
  stdin.on('keypress', (_, key) => {
    const name = key.name;
    notice = '';
    if (key.ctrl && name === 'c') return quit();
    const delta = ['down', 'j'].includes(name) ? 1 : ['up', 'k'].includes(name) ? -1 : 0;
    if (menu || name === 's') return settingsKey(name, delta);
    if (name === 'q' || name === 'escape') return quit();
    if (name === 'r') return refresh();
    if (inbox) {
      if (problem || !enabled(sources[active])) return draw();
      if (['tab', 'left', 'right'].includes(name) && enabled(sources[1 - active])) active = 1 - active;
      const items = sources[active].data || [];
      selected[active] = Math.max(0, Math.min(items.length - 1, selected[active] + delta));
      const url = items[selected[active]]?.url;
      if (name === 'return' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+$/.test(url)) {
        execFile('open', [url], error => {
          if (error) { notice = style(33, text.linkError); draw(); }
        });
      }
    } else scroll += delta;
    draw();
  });
  stdout.on('resize', draw);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, quit);
  const timer = setInterval(refresh, 120_000);
  if (inbox && process.env.REX_BLOCK) {
    watcher = spawn('rex', ['do', '-b', process.env.REX_BLOCK, join(__dirname, 'rex-dev-panels.lua'), 'follow=true', '--fail-fast'],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    createInterface({ input: watcher.stdout }).on('line', line => {
      if (line.startsWith('"')) refresh(JSON.parse(line));
    });
    function disconnected() {
      if (controller?.signal.aborted) return;
      controller?.abort();
      controller = null;
      cwd = repo = null;
      loading = false;
      clearLists();
      clearInterval(timer);
      problem = text.watchError;
      draw();
    }
    watcher.on('error', disconnected);
    watcher.on('exit', disconnected);
  } else refresh(inbox ? process.cwd() : undefined);
}

if (require.main === module) main(process.argv[2] === 'rex-dev-github');
module.exports = { clean, quota };
