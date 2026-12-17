#!/usr/bin/env node
// Claude Code status line command. Claude Code reports plan usage (rate_limits) only to its
// status line, so this saves that part for the AI usage panel, then runs the status line
// command given as its argument (if any) with the same input, so an existing one keeps working:
//   "statusLine": { "type": "command", "command": "node /path/to/claude-statusline.js '<existing command>'" }
const { spawn } = require('node:child_process');
const { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const { statusFile, PLAN_WINDOWS } = require('./claude');

const LOCK_WAIT_MS = 500;
const LOCK_STALE_MS = 5_000;
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Several Claude Code sessions run this at once: serialize read-merge-write per profile.
// Gives up (returns false) rather than hold up the status line.
function withLock(path, fn) {
  const lock = `${path}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx', 0o600));
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
      } catch {}
      if (Date.now() > deadline) return false;
      sleep(10);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

function readSaved(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

// One window's reading vs what is stored. Usage within a window only grows, so a lower reading
// for the same reset time (or one for an earlier window) is a stale replay from another session:
// keep the stored value and its observation time. A later reset time is a new window and may
// start lower. Only a reading that moves the state forward counts as a new observation.
function mergeWindow(stored, reading, now) {
  const used = reading?.used_percentage;
  const resetsAt = reading?.resets_at;
  if (!Number.isFinite(used)) return stored;
  const next = { used_percentage: used, resets_at: Number.isFinite(resetsAt) ? resetsAt : null, observed_at: now };
  if (!stored) return next;
  const storedReset = Number.isFinite(stored.resets_at) ? stored.resets_at : -Infinity;
  const readingReset = Number.isFinite(resetsAt) ? resetsAt : -Infinity;
  if (readingReset > storedReset) return next;
  if (readingReset < storedReset) return stored;
  return used > stored.used_percentage ? next : stored;
}

// Keeps only the plan usage numbers: the rest of the input (paths, session ids) stays out of the cache.
function saveRateLimits(payload, path, now = Date.now()) {
  let limits;
  try {
    limits = JSON.parse(payload)?.rate_limits;
  } catch {
    return false;
  }
  if (!limits || typeof limits !== 'object') return false;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return withLock(path, () => {
    const windows = { ...readSaved(path)?.windows };
    let changed = false;
    for (const [, key] of PLAN_WINDOWS) {
      const merged = mergeWindow(windows[key], limits[key], now);
      if (merged && merged !== windows[key]) {
        windows[key] = merged;
        changed = true;
      }
    }
    if (!changed) return false;
    const temp = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ version: 2, windows }) + '\n', { mode: 0o600 });
      renameSync(temp, path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    return true;
  });
}

function main() {
  const chunks = [];
  process.stdin.on('data', chunk => chunks.push(chunk));
  process.stdin.on('end', () => {
    const payload = Buffer.concat(chunks);
    try {
      saveRateLimits(payload.toString('utf8'), statusFile());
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
module.exports = { saveRateLimits, mergeWindow };
