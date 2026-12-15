const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');

const run = promisify(execFile);
const timeout = 15_000;

async function repository(cwd, signal) {
  if (!cwd) return null;
  const { stdout } = await run('git', ['remote', '-v'], { cwd, timeout, signal, env: { ...process.env, LC_ALL: 'C' } });
  const remotes = stdout.split('\n').filter(line => line.endsWith('(fetch)'));
  const origin = remotes.find(line => line.startsWith('origin\t')) ?? (remotes.length === 1 && remotes[0]);
  if (!origin) return null;
  const url = origin.split(/\s+/)[1];
  const match = /^(git@|ssh:\/\/(?:git@)?|(?:https?|git):\/\/(?:[^/]*@)?)([\w.-]+)(?::\d+)?[/:]([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  if (!match) return null;
  const [, protocol, host, repo] = match;
  if (/^(ssh\.)?github\.com$/i.test(host)) return repo;
  // SSH aliases (e.g. separate personal/work keys): -G resolves locally, without connecting.
  if (!/^(git@|ssh:)/.test(protocol) || host.startsWith('-')) return null;
  const config = await run('ssh', ['-G', host], { timeout, signal });
  return /^hostname (ssh\.)?github\.com$/im.test(config.stdout) ? repo : null;
}

async function github(kind, repo, signal) {
  const fields = kind === 'pr'
    ? 'title,number,url,updatedAt,author,isDraft'
    : 'title,number,url,updatedAt,author';
  const { stdout } = await run('gh', [
    kind, 'list', '--repo', `github.com/${repo}`, '--state', 'open', '--limit', '31',
    '--json', fields,
  ], { timeout, signal, env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
  const raw = JSON.parse(stdout);
  const items = raw.slice(0, 30);
  if (raw.length > 30) items.more = true;
  return items;
}

// The primary window can itself be weekly. Never infer its duration from its position.
function codexGroups({ rateLimits }) {
  const rows = [rateLimits?.primary, rateLimits?.secondary]
    .filter(w => Number.isFinite(w?.usedPercent))
    .map(({ windowDurationMins: mins, usedPercent, resetsAt }) => ({
      window: !mins ? '' : mins % 1440 === 0 ? `${mins / 1440}d` : mins % 60 === 0 ? `${mins / 60}h` : `${mins}m`,
      used: usedPercent, reset: resetsAt ? resetsAt * 1000 : null,
    }));
  if (!rows.length) throw new Error('No Codex quota');
  return [{ name: 'Codex', rows }];
}

// Codex owns authentication. Only request account limits, never start a thread.
function codex(signal) {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server', '--stdio'], {
      timeout, signal, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      lines.close();
      fn(value);
    };
    const lines = createInterface({ input: child.stdout });
    child.on('error', error => finish(reject, error));
    child.stdin.on('error', error => finish(reject, error));
    child.on('close', (_, sig) => {
      const error = !signal?.aborted && sig === 'SIGTERM'
        ? Object.assign(new Error('Codex timed out'), { code: 'ETIMEDOUT' })
        : new Error('Codex closed without quota');
      finish(reject, error);
    });
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    lines.on('line', line => {
      try {
        const message = JSON.parse(line);
        if (message.error) throw new Error(message.error.message || 'Codex RPC failed');
        if (message.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read', params: null });
        } else if (message.id === 2) {
          finish(resolve, codexGroups(message.result));
          child.stdin.end();
        }
      } catch (error) {
        child.kill();
        finish(reject, error);
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'rex_usage', version: '1.0.0' } } });
  });
}

function agyGroups({ command }) {
  const groups = command?.data?.groups;
  if (!groups?.length) throw new Error('No Antigravity quota');
  return groups.map(group => {
    const rows = group.buckets.map(bucket => {
      const left = bucket.remaining_fraction;
      return {
        window: bucket.window === 'weekly' ? '7d' : bucket.window,
        used: Number.isFinite(left) ? Math.round(100 * (1 - left)) : null,
        reset: bucket.reset_time ? Date.parse(bucket.reset_time) : null,
      };
    });
    rows.sort((a, b) => (b.window === '5h') - (a.window === '5h'));
    return { name: group.name.replace(/ models$/i, ''), rows };
  });
}

async function antigravity(signal) {
  const { stdout } = await run('agy', ['usage', '--json'], { timeout, signal });
  return agyGroups(JSON.parse(stdout));
}

module.exports = { repository, github, codex, antigravity, codexGroups, agyGroups };
