#!/usr/bin/env node
// Claude Code status line command. Claude Code reports plan usage (rate_limits) only to its
// status line, so this saves that part for the AI usage panel, then runs the status line
// command given as its argument (if any) with the same input, so an existing one keeps working:
//   "statusLine": { "type": "command", "command": "node /path/to/claude-statusline.js '<existing command>'" }
const { spawn } = require('node:child_process');
const { mkdirSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const { statusFile } = require('./claude');

// Keeps only rate_limits: the rest of the input (paths, session ids) stays out of the cache.
function saveRateLimits(payload, path, now = Date.now()) {
  let limits;
  try {
    limits = JSON.parse(payload)?.rate_limits;
  } catch {
    return false;
  }
  if (!limits || typeof limits !== 'object') return false;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ saved_at: now, rate_limits: limits }) + '\n', { mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return true;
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
module.exports = { saveRateLimits };
