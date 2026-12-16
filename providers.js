const { codex, antigravity } = require('./sources');

// Every usage source the panel can show. `load(signal)` resolves to
// [{ name, rows }], where a row is { window, used, reset } (quota %) or { window, tokens }.
const providers = [
  { id: 'codex', name: 'Codex', load: codex, hint: 'codex login status' },
  { id: 'antigravity', name: 'Antigravity', load: antigravity, hint: 'agy usage' },
];

module.exports = { providers, providerIds: providers.map(provider => provider.id) };
