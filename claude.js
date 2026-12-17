const { createReadStream } = require('node:fs');
const { readdir, readFile, stat } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');
const { createInterface } = require('node:readline');
const { addAbortSignal } = require('node:stream');

const COUNTERS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
const WINDOWS = [['5h', 5 * 3600_000], ['7d', 7 * 86_400_000]];
// path -> { mtimeMs, size, entries }. Session logs only grow, so (mtime, size) is a safe change check.
const cache = new Map();

// One Claude Code log line -> { key, time, tokens } for an assistant reply, otherwise null.
// The same reply is often logged on several lines, so `key` identifies it for de-duplication.
function usageEntry(line) {
  if (!line.includes('"usage"')) return null;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  const usage = record?.message?.usage;
  if (record.type !== 'assistant' || !usage) return null;
  const time = Date.parse(record.timestamp);
  if (!Number.isFinite(time)) return null;
  const tokens = COUNTERS.reduce((sum, key) => sum + (Number.isFinite(usage[key]) ? usage[key] : 0), 0);
  return { key: `${record.message.id}:${record.requestId}`, time, tokens };
}

// One reply can appear on many lines: streamed duplicates a few seconds apart, and copies in a
// continued session with every counter at 0. Merge them so the result never depends on file
// order: the largest count is the reply's real usage, the earliest timestamp is when it happened.
function claudeGroups(entries, now = Date.now()) {
  const replies = new Map();
  for (const { key, time, tokens } of entries) {
    const known = replies.get(key);
    replies.set(key, known
      ? { time: Math.min(known.time, time), tokens: Math.max(known.tokens, tokens) }
      : { time, tokens });
  }
  const totals = WINDOWS.map(() => 0);
  for (const { time, tokens } of replies.values()) {
    if (time > now) continue;
    WINDOWS.forEach(([, span], i) => {
      if (now - time <= span) totals[i] += tokens;
    });
  }
  return [{ name: 'Claude Code', rows: WINDOWS.map(([window], i) => ({ window, tokens: totals[i] })) }];
}

// The Claude Code profile in use: CLAUDE_CONFIG_DIR selects another account's configuration.
function configDir(env = process.env) {
  return resolve(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
}

function claudeDir(env = process.env) {
  return join(configDir(env), 'projects');
}

const missing = error => {
  if (error.code !== 'ENOENT') throw error;
};

// Session logs sit at <project>/<session>.jsonl, subagent logs one level deeper.
// Only a file removed during the scan is skipped: any other failure would make the total too low.
async function* logFiles(dir, since, statFile = stat) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return; // removed while scanning
    throw error;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* logFiles(path, since, statFile);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      const info = await statFile(path).catch(missing);
      if (info && info.mtimeMs >= since) yield { path, mtimeMs: info.mtimeMs, size: info.size };
    }
  }
}

async function readEntries(file, signal) {
  const hit = cache.get(file.path);
  if (hit && hit.mtimeMs === file.mtimeMs && hit.size === file.size) return hit.entries;
  const entries = [];
  const input = createReadStream(file.path, { encoding: 'utf8' });
  if (signal) addAbortSignal(signal, input);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const entry = usageEntry(line);
      if (entry) entries.push(entry);
    }
  } catch (error) {
    missing(error); // removed between stat and read
    cache.delete(file.path);
    return [];
  }
  cache.set(file.path, { mtimeMs: file.mtimeMs, size: file.size, entries });
  return entries;
}

// Where claude-statusline.js keeps the plan usage Claude Code reported: one folder per
// profile, so two accounts sharing a cache directory never see each other's quota.
function statusDir(env = process.env) {
  const profile = createHash('sha256').update(configDir(env)).digest('hex').slice(0, 16);
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'rex-dev-extensions', 'claude-usage', profile);
}

const PLAN_WINDOWS = [['5h', 'five_hour'], ['7d', 'seven_day']];

// Orders two readings of one window: a later reset is a newer window, and within one window
// usage only goes up. Readings without a reset time sort before any that have one.
function compareWindow(a, b) {
  const resetA = Number.isFinite(a.resets_at) ? a.resets_at : -Infinity;
  const resetB = Number.isFinite(b.resets_at) ? b.resets_at : -Infinity;
  if (resetA !== resetB) return resetA < resetB ? -1 : 1;
  return Math.sign(a.used_percentage - b.used_percentage);
}

// Saved readings (each { observed_at, windows }) -> the newest value of each window, with the
// latest time a session received it from Claude. The result does not depend on the order of the
// readings, so it does not matter which session wrote first or how long a writer was paused.
function mergeReadings(readings) {
  const windows = {};
  for (const reading of readings) {
    const observed = Number.isFinite(reading?.observed_at) ? reading.observed_at : null;
    for (const [, key] of PLAN_WINDOWS) {
      const window = reading?.windows?.[key];
      if (!window || !Number.isFinite(window.used_percentage)) continue;
      const next = {
        used_percentage: window.used_percentage,
        resets_at: Number.isFinite(window.resets_at) ? window.resets_at : null,
        observed_at: observed,
      };
      const best = windows[key];
      const order = best ? compareWindow(next, best) : 1;
      const later = observed != null && (best?.observed_at == null || observed > best.observed_at);
      if (order > 0 || (order === 0 && later)) windows[key] = next;
    }
  }
  return Object.keys(windows).length ? { windows } : null;
}

// Saved status line data -> quota rows like Codex, or null when there is nothing usable.
// A window past its reset shows a dash: the old percentage no longer applies. The rows say so
// (clearsAtReset), so the panel also hides them once the reset passes between two loads.
// Each row keeps when its value was observed, so the panel dates only the rows it shows.
function planGroups(saved, now = Date.now()) {
  const windows = saved?.windows;
  if (!windows || typeof windows !== 'object') return null;
  const rows = PLAN_WINDOWS
    .filter(([, key]) => windows[key] && typeof windows[key] === 'object')
    .map(([window, key]) => {
      const { used_percentage: used, resets_at: resetsAt, observed_at: observed } = windows[key];
      const reset = Number.isFinite(resetsAt) ? resetsAt * 1000 : null;
      const live = Number.isFinite(used) && (reset == null || reset > now);
      return {
        window, used: live ? Math.round(used) : null, reset: live ? reset : null,
        observed: live && Number.isFinite(observed) ? observed : null, clearsAtReset: true,
      };
    });
  if (!rows.length) return null;
  return [{ name: 'Claude Code', rows }];
}

// Every saved reading in a profile's folder, skipping files removed meanwhile or unreadable JSON.
async function readReadings(dir) {
  let names;
  try {
    names = await readdir(dir);
  } catch (error) {
    missing(error);
    return [];
  }
  const readings = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      readings.push({ ...JSON.parse(await readFile(join(dir, name), 'utf8')), name });
    } catch (error) {
      if (!(error instanceof SyntaxError)) missing(error);
    }
  }
  return readings;
}

// Plan usage (%) when the status line hook has saved it, otherwise tokens from local logs.
async function claude(signal, { dir = claudeDir(), status = statusDir(), now = Date.now() } = {}) {
  const plan = planGroups(mergeReadings(await readReadings(status)), now);
  if (plan) return plan;
  await stat(dir); // ENOENT: Claude Code has not run on this machine (or CLAUDE_CONFIG_DIR is wrong)
  const since = now - WINDOWS.at(-1)[1];
  const entries = [];
  const scanned = new Set();
  for await (const file of logFiles(dir, since)) {
    signal?.throwIfAborted();
    scanned.add(file.path);
    for (const entry of await readEntries(file, signal)) entries.push(entry);
  }
  for (const path of cache.keys()) if (!scanned.has(path)) cache.delete(path);
  return claudeGroups(entries, now);
}

module.exports = {
  usageEntry, claudeGroups, planGroups, claude, claudeDir, configDir, logFiles,
  statusDir, PLAN_WINDOWS, compareWindow, mergeReadings, readReadings,
};
