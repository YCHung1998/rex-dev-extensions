# Rex Dev Extensions

Two panels for [Rex](https://www.superlogical.com/rex/docs) show open GitHub issues and pull requests for your current repository, along with your Codex and Antigravity usage. Open either panel on its own or stack both on the right side of your tab. Your terminal keeps focus.

## Quick start

These instructions are for macOS. You need Rex, Git, and Node.js (version 24 recommended). No `npm install` is required. Make sure `rex`, `git`, `node`, and the CLI for each service you use are on your `PATH` inside Rex.

| Feature | Required tool | Sign in |
| --- | --- | --- |
| GitHub issues and pull requests | [GitHub CLI](https://cli.github.com/) | `gh auth login` |
| Codex usage | Codex CLI with `codex app-server --stdio` support | Run `codex login` and sign in with your ChatGPT account |
| Antigravity usage | Antigravity CLI with `agy usage --json` support | `agy login` |

Sign in only to the services you want to use. The panels reuse your CLI sessions, so you don't need to put tokens in a configuration file.

### 1. Clone the repository

```sh
git clone https://github.com/i-am-harveyt/rex-dev-extensions.git "$HOME/.config/rex/rex-dev-extensions"
```

### 2. Load the panels

**Append** the following lines to `~/.config/rex/init.lua` without replacing your existing configuration. If you use a custom path, edit the [configuration file Rex loads](https://www.superlogical.com/rex/docs/customize/config) instead.

```lua
dofile(os.getenv("HOME") .. "/.config/rex/rex-dev-extensions/rex-dev-panels.lua")
rex.bind("cmd+alt+p", "dev_panels")
rex.bind("cmd+shift+g", "github_inbox")
rex.bind("cmd+shift+u", "ai_usage")
```

If you cloned the repository elsewhere, update the path in `dofile`. If a shortcut conflicts with an existing binding, change or omit the corresponding `rex.bind` line.

### 3. Check and reload the configuration

```sh
rex config check && rex config reload
```

In a Rex terminal, `cd` into a GitHub repository and press **⌘⌥P** or run `rex do dev_panels`.

Both panels default to Traditional Chinese. **To switch to English**, focus a panel, press `s` to open settings, then press `→` and `Enter`. Repeat for the other panel if you want both in English.

## Keyboard shortcuts

Each Rex tab has its own panels.

| Shortcut | Rex command | Action |
| --- | --- | --- |
| `⌘⌥P` | `rex do dev_panels` | Open both panels or add the missing one. If both are open, close them together. |
| `⌘⇧G` | `rex do github_inbox` | Toggle the GitHub panel. |
| `⌘⇧U` | `rex do ai_usage` | Toggle the AI usage panel. |

Click a panel to focus it, then use these keys:

| Key | Action |
| --- | --- |
| `s` | Open settings for the focused panel. |
| `↑` / `↓` or `k` / `j` | Select a GitHub item or scroll through usage. |
| `Tab` or `←` / `→` | Switch between issues and pull requests. |
| `Enter` | Open the selected GitHub item in your default browser using the macOS `open` command. |
| `r` | Reload settings and refresh data. Both panels also refresh automatically every two minutes. |
| `q` or `Esc` | Close the focused panel. |

## Panel settings

Press **`s`** in either panel. Use `↑` / `↓` to select a setting and `←` / `→` or `Space` to change it. Press **`Enter` to save and apply** your changes. Press `Esc`, `q`, or `s` again to discard them.

### GitHub

The panel shows up to 30 open issues and 30 open pull requests for the current repository. It follows the last terminal you focused in the same tab and updates when you change directories or switch terminal panes. Focusing either panel keeps the previous terminal as the source.

- Show or hide issues, pull requests, item numbers, and the time since each item's last update. Hide both numbers and update times to fit each item on one line.
- The panel uses `origin` if available. Without `origin`, the repository must have exactly one remote. The panel supports GitHub.com HTTPS and SSH URLs, including SSH aliases that resolve to GitHub.com.
- Outside a GitHub repository, the panel clears both lists rather than showing items from other projects. If you don't see the repository you expect, run `git remote -v` and `gh auth status` in the terminal you're working in.

### AI usage

Choose which services to show: Codex, Antigravity, or both. For Antigravity, you can also select the **Gemini** and **Claude and GPT** model groups independently.

Filter by the 5-hour or 7-day quota window, switch between **used** and **remaining** percentages, and show or hide progress bars and reset times.

The panel shows only the quota windows each service reports. For example, if Codex reports only a weekly limit, you won't see a 5-hour row. Reset times use your local time zone. A dash (`—`) means the service didn't provide a value.

### Local preferences

Each panel has its own language and display settings. The panels use built-in defaults until you save a change. The first time you save, the panel creates `github.json` or `usage.json` in the extension directory. Git ignores both files. If you edit one manually, press `r` in the corresponding panel to reload it.

## Updates and tests

From the extension directory, run `git pull --ff-only`, then `rex config check && rex config reload`. Close and reopen the panels to load the updated code.

To run the tests, use the following command from the extension directory. You don't need to sign in to GitHub or either AI service.

```sh
node --test test/panel.test.js
```
