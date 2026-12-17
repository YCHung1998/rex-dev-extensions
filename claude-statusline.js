#!/usr/bin/env node
// Claude Code status line command. Claude Code reports plan usage (rate_limits) only to its
// status line, so this saves that part for the AI usage panel, then runs the status line
// command given as its argument (if any) with the same input, so an existing one keeps working:
//   "statusLine": { "type": "command", "command": "node /path/to/claude-statusline.js '<existing command>'" }
const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { statusDir, PLAN_WINDOWS, compareWindow, mergeReadings } = require('./claude');

const TEMP_TTL_MS = 60_000;

// When this session last heard from Claude: the status line also runs on events that are not
// responses, repeating the rate limits of the last response. That response was written to the
// session's transcript, so its modification time dates the reading; a session that has been idle
// for an hour repeats hour-old numbers with an hour-old time. Without a transcript, use now.
function observedAt(input, now) {
  const path = input?.transcript_path;
  if (typeof path !== 'string' || !path) return now;
  try {
    return Math.min(now, Math.floor(statSync(path).mtimeMs));
  } catch {
    return now;
  }
}

// rate_limits -> { observed_at, windows } with only the numbers the panel needs, or null.
function readingOf(limits, now) {
  const windows = {};
  for (const [, key] of PLAN_WINDOWS) {
    const window = limits?.[key];
    if (!window || !Number.isFinite(window.used_percentage)) continue;
    windows[key] = {
      used_percentage: window.used_percentage,
      resets_at: Number.isFinite(window.resets_at) ? window.resets_at : null,
    };
  }
  return Object.keys(windows).length ? { observed_at: now, windows } : null;
}

function readAll(dir) {
  const readings = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      readings.push({ ...JSON.parse(readFileSync(join(dir, name), 'utf8')), name });
    } catch {}
  }
  return readings;
}

const time = value => (Number.isFinite(value) ? value : -Infinity);

// A reading is no longer needed once each of its windows has reset, or is behind another file:
// a strictly newer value, or the same value observed strictly later. What the merge picks for a
// window is never behind anything, so it is never removed, even by a writer pruning from an
// out-of-date listing: files never change, and a file behind another stays behind.
function superseded(reading, latest, now) {
  return PLAN_WINDOWS.every(([, key]) => {
    const window = reading.windows?.[key];
    if (!window) return true;
    if (Number.isFinite(window.resets_at) && window.resets_at * 1000 <= now) return true;
    const best = latest?.windows?.[key];
    if (!best) return false;
    const order = compareWindow(window, best);
    return order < 0 || (order === 0 && time(reading.observed_at) < time(best.observed_at));
  });
}

// `hooks` are pause points for tests only (they let other writers run in between).
function prune(dir, now, hooks = {}) {
  const readings = readAll(dir);
  const latest = mergeReadings(readings);
  hooks.afterListing?.();
  for (const reading of readings) {
    if (superseded(reading, latest, now)) rmSync(join(dir, reading.name), { force: true });
  }
  // Leftovers of writers that died before publishing. File times are wall-clock times, so this
  // compares with the real clock, not with the reading's time.
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.tmp')) continue;
    try {
      if (Date.now() - statSync(join(dir, name)).mtimeMs > TEMP_TTL_MS) rmSync(join(dir, name), { force: true });
    } catch {}
  }
}

// Saves the plan usage numbers and when they were observed (nothing else from the input: paths
// and session ids stay out of the cache) as a new file that is never modified, named by its
// contents. Nothing is ever overwritten: a writer paused for any length of time, or a session
// repeating old numbers, can only add a reading that is behind, which the merge ignores and
// pruning removes. Returns whether a new reading was recorded.
function saveRateLimits(payload, dir, now = Date.now(), hooks = {}) {
  let reading;
  try {
    const input = JSON.parse(payload);
    reading = readingOf(input?.rate_limits, observedAt(input, now));
  } catch {
    return false;
  }
  if (!reading) return false;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${createHash('sha256').update(JSON.stringify(reading)).digest('hex').slice(0, 16)}.json`;
  const temp = join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  let created = true;
  writeFileSync(temp, JSON.stringify(reading) + '\n', { mode: 0o600, flag: 'wx' });
  hooks.beforePublish?.();
  try {
    linkSync(temp, join(dir, name)); // publishes the complete file, or fails if it already exists
  } catch (error) {
    // EEXIST: this reading is already saved. ENOENT: the writer stalled so long that its
    // temporary file was cleaned up; its reading is out of date by now anyway.
    if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error;
    created = false;
  } finally {
    rmSync(temp, { force: true });
  }
  prune(dir, now, hooks);
  return created;
}

function main() {
  const chunks = [];
  process.stdin.on('data', chunk => chunks.push(chunk));
  process.stdin.on('end', () => {
    const payload = Buffer.concat(chunks);
    try {
      saveRateLimits(payload.toString('utf8'), statusDir());
    } catch {
      // Never break the status line over the panel's cache.
    }
    const next = process.argv[2];
    if (!next) return;
    const child = spawn('sh', ['-c', next], { stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', () => process.exit(1));
    child.on('close', code => process.exit(code ?? 1));
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
}

if (require.main === module) main();
module.exports = { saveRateLimits };
