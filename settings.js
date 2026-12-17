const { readFileSync, writeFileSync, renameSync, rmSync } = require('node:fs');
const { providerIds } = require('./providers');

const labels = {
  'zh-TW': {
    used: '用量  /  已用 %', remaining: '用量  /  剩餘 %', reset: '重設時間',
    loading: '讀取中…', updating: '更新中…', keys: 'r 更新  q 關閉', scroll: '↑↓ 捲動',
    missing: '找不到指令', failed: '讀取失敗', timeout: '讀取逾時 · 按 r 重試', authError: '尚未登入',
    networkError: '網路連線失敗 · 按 r 重試', empty: '沒有符合設定的額度', invalid: '設定錯誤',
    settings: '用量設定', shortcut: 's 設定', language: '語言 · 繁體中文', showBar: '進度條', showReset: '重設時間',
    controls: '↑↓ 選擇  ←→ 切換  ↵ 儲存  Esc 取消', conflict: '檔案已變更，請取消後重開', saveError: '無法儲存',
    compactControls: '↑↓ ←→  ↵ 儲存  Esc 取消',
    githubSettings: 'GitHub 設定', showIssues: 'Issues', showPullRequests: 'Pull requests', showNumber: '編號', showAuthor: '作者', showAge: '更新時間',
    project: '目前專案', noLists: '按 s 選擇要顯示的清單', noItems: '沒有待處理項目', noMatches: '沒有符合篩選的項目', disabled: '此 repo 未啟用 Issues',
    notGit: '目前目錄不是 Git repo', remoteError: '無法讀取 Git remote', noRepo: '目前沒有 GitHub repo',
    linkError: '無法開啟 GitHub 連結', watchError: '無法追蹤 Rex 工作目錄 · 按 r 重連', open: '↵ 開啟', switch: 'Tab 切換',
    searchHint: '/ 篩選', searchControls: '↵ 套用  Esc 清除', copiedUrl: '已複製連結', copiedNumber: '已複製', copyError: '無法複製到剪貼簿',
    updatedAgo: '{age} 前的資料',
    usageTitle: '用量', usedColumn: '已用', remainingColumn: '剩餘', resetColumn: '重設', resetIn: '{time} 後',
  },
  en: {
    used: 'Usage  /  Used %', remaining: 'Usage  /  Remaining %', reset: 'Reset',
    loading: 'Loading…', updating: 'Updating…', keys: 'r refresh  q close', scroll: '↑↓ scroll',
    missing: 'Command not found', failed: 'Failed to load', timeout: 'Timed out · Press r to retry', authError: 'Not signed in',
    networkError: 'Network error · Press r to retry', empty: 'No matching quotas', invalid: 'Invalid setting',
    settings: 'Usage settings', shortcut: 's settings', language: 'Language · English', showBar: 'Progress bar', showReset: 'Reset time',
    controls: '↑↓ Move  ←→ Toggle  ↵ Save  Esc Back', conflict: 'File changed. Cancel and reopen.', saveError: 'Cannot save',
    compactControls: '↑↓ ←→  ↵ Save  Esc Back',
    githubSettings: 'GitHub settings', showIssues: 'Issues', showPullRequests: 'Pull requests', showNumber: 'Item number', showAuthor: 'Author', showAge: 'Time since update',
    project: 'Current repo', noLists: 'Press s to choose a list', noItems: 'No open items', noMatches: 'No matching items', disabled: 'Issues disabled for this repo',
    notGit: 'Not a Git repository', remoteError: 'Cannot read Git remote', noRepo: 'No GitHub repository',
    linkError: 'Cannot open GitHub link', watchError: 'Lost Rex directory · Press r to reconnect', open: '↵ open', switch: 'Tab',
    searchHint: '/ filter', searchControls: '↵ Apply  Esc Clear', copiedUrl: 'Copied link', copiedNumber: 'Copied', copyError: 'Cannot copy to clipboard',
    updatedAgo: 'data from {age} ago',
    usageTitle: 'Usage', usedColumn: 'Used', remainingColumn: 'Left', resetColumn: 'Resets', resetIn: 'in {time}',
  },
};

function defaultLanguage(env = process.env) {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || '';
  return /^zh(?:[-_]|$)/i.test(locale) ? 'zh-TW' : 'en';
}

const githubDefaults = { language: 'zh-TW', showIssues: true, showPullRequests: true, showNumber: true, showAuthor: true, showAge: true };
const usageDefaults = { language: 'zh-TW', display: 'used', providers: ['codex', 'antigravity'], showBar: true, showReset: true };
const defaultsFor = panel => ({ ...(panel === 'github' ? githubDefaults : usageDefaults), language: defaultLanguage() });

function parseSettings(text, panel) {
  const config = JSON.parse(text);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('JSON');
  const defaults = defaultsFor(panel);
  const checks = panel === 'github' ? {} : {
    display: v => ['used', 'remaining'].includes(v),
    providers: v => Array.isArray(v) && v.every(p => providerIds.includes(p)),
    antigravityGroups: v => Array.isArray(v) && v.every(g => typeof g === 'string' && g.trim()),
    windows: v => Array.isArray(v) && v.every(w => typeof w === 'string' && /^\d+[mhd]$/.test(w)),
  };
  checks.language = v => typeof v === 'string' && Object.hasOwn(labels, v);
  for (const [key, value] of Object.entries(config)) {
    const valid = Object.hasOwn(checks, key) ? checks[key](value)
      : typeof defaults[key] === 'boolean' && typeof value === 'boolean';
    if (!valid) throw new Error(key);
  }
  return { ...defaults, ...config };
}

function visibleGroups(groups, provider, config) {
  const result = [];
  for (const group of groups) {
    if (provider === 'antigravity' && config.antigravityGroups && !config.antigravityGroups.includes(group.name)) continue;
    const rows = config.windows ? group.rows.filter(row => config.windows.includes(row.window)) : group.rows;
    if (rows.length) result.push({ ...group, rows });
  }
  return result;
}

function readSettingsText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  }
}

function openSettings(path, panel) {
  const original = readSettingsText(path);
  const draft = parseSettings(original, panel);
  const options = (key, choices) => [...new Set([...choices, ...(draft[key] ?? [])])].map(value => [key, value]);
  const rows = panel === 'github' ? Object.keys(githubDefaults).map(key => [key]) : [
    ['language'], ['display'],
    ...providerIds.flatMap(id => id === 'antigravity'
      ? [['providers', id], ...options('antigravityGroups', ['Gemini', 'Claude and GPT'])]
      : [['providers', id]]),
    ...options('windows', ['5h', '7d']), ['showBar'], ['showReset'],
  ];
  return { original, panel, draft, rows, cursor: 0 };
}

function toggleSetting(menu) {
  const { draft, rows, cursor } = menu;
  const [key, value] = rows[cursor];
  if (key === 'language') draft.language = draft.language === 'zh-TW' ? 'en' : 'zh-TW';
  else if (key === 'display') draft.display = draft.display === 'used' ? 'remaining' : 'used';
  else if (!value) draft[key] = !draft[key];
  else {
    // An omitted filter means all options, not an empty selection.
    const selected = draft[key] ?? rows.filter(row => row[0] === key).map(row => row[1]);
    draft[key] = selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value];
  }
}

function saveSettings(path, { original, panel, draft }) {
  if (readSettingsText(path) !== original) return false;
  if (JSON.stringify(parseSettings(original, panel)) === JSON.stringify(draft)) return true;
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    if (error.code !== 'EEXIST') rmSync(temp, { force: true });
    throw error;
  }
  return true;
}

module.exports = { labels, defaultLanguage, readSettingsText, parseSettings, visibleGroups, openSettings, toggleSetting, saveSettings };
