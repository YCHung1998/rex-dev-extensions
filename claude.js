const COUNTERS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
const WINDOWS = [['5h', 5 * 3600_000], ['7d', 7 * 86_400_000]];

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

function claudeGroups(entries, now = Date.now()) {
  const seen = new Set();
  const totals = WINDOWS.map(() => 0);
  for (const { key, time, tokens } of entries) {
    if (seen.has(key) || time > now) continue;
    seen.add(key);
    WINDOWS.forEach(([, span], i) => {
      if (now - time <= span) totals[i] += tokens;
    });
  }
  return [{ name: 'Claude Code', rows: WINDOWS.map(([window], i) => ({ window, tokens: totals[i] })) }];
}

module.exports = { usageEntry, claudeGroups };
