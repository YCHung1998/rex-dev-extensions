# Rex Dev Extensions

Two panels for [Rex](https://www.superlogical.com/rex/docs) show open GitHub issues and pull requests for your current repository, along with your Codex, Antigravity, and Claude Code usage. Open either panel on its own or stack both on the right side of your tab. Your terminal keeps focus.

## Quick start

These instructions are for macOS. You need Rex, Git, and Node.js (version 24 recommended). No `npm install` is required. Make sure `rex`, `git`, `node`, and the CLI for each service you use are on your `PATH` inside Rex.

| Feature | Required tool | Sign in |
| --- | --- | --- |
| GitHub issues and pull requests | [GitHub CLI](https://cli.github.com/) | `gh auth login` |
| Codex usage | Codex CLI with `codex app-server --stdio` support | Run `codex login` and sign in with your ChatGPT account |
| Antigravity usage | Antigravity CLI with `agy usage --json` support | `agy login` |
| Claude Code usage | [Claude Code](https://code.claude.com/docs) | None. For plan usage %, add the status line command below |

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

Both panels automatically pick Traditional Chinese or English from your system locale. To switch languages manually, focus a panel, press `s` to open settings, then press `→` and `Enter`.

## Keyboard shortcuts

Each Rex tab has its own panels.

| Shortcut | Rex command | Action |
| --- | --- | --- |
| `⌘⌥P` | `rex do dev_panels` | Open both panels or add the missing one. If both are open, close them together. |
| `⌘⇧G` | `rex do github_inbox` | Toggle the GitHub panel. |
| `⌘⇧U` | `rex do ai_usage` | Toggle the AI usage panel. |

Click a panel to focus it, then use these keys (or use your mouse wheel to scroll, click to select or toggle settings, and double-click a GitHub item to open it; hold `Option` to select text):

| Key | Action |
| --- | --- |
| `s` | Open settings for the focused panel. |
| `↑` / `↓` or `k` / `j` | Select a GitHub item or scroll through usage (`g` / `G` jumps to top / bottom, `PageUp` / `PageDown` jumps by page). |
| `Tab` or `←` / `→` | Switch between issues and pull requests. |
| `/` | Filter GitHub items by title, number, author, or draft status. Press `Enter` to keep the filter or `Esc` to clear it. |
| `Enter` | Open the selected GitHub item in your default browser using the macOS `open` command. |
| `y` / `c` | Copy the selected GitHub item's URL (`y`) or `#number` (`c`) to the clipboard. |
| `r` | Reload settings, reconnect directory tracking if lost, and refresh data. Both panels also refresh automatically every two minutes. |
| `Esc` | Clear an active filter, or return focus to your previous terminal without closing the panel. |
| `q` | Close the focused panel. |

## Panel settings

Press **`s`** in either panel. Use `↑` / `↓` to select a setting and `←` / `→` or `Space` to change it (or click a row directly). Press **`Enter` to save and apply** your changes. Press `Esc`, `q`, or `s` again to discard them.

### GitHub

The panel shows up to 30 open issues and 30 open pull requests (`30+` when more exist) for the current repository. It follows the last terminal you focused in the same tab and updates when you change directories or switch terminal panes. Focusing either panel keeps the previous terminal as the source.

- Show or hide issues, pull requests, item numbers, authors, and the time since each item's last update. Hide numbers, authors, and update times to fit each item on one line. Draft pull requests are marked automatically.
- The panel uses `origin` if available. Without `origin`, the repository must have exactly one remote. The panel supports GitHub.com HTTPS and SSH URLs, including SSH aliases that resolve to GitHub.com.
- Outside a GitHub repository, the panel clears both lists rather than showing items from other projects. If you don't see the repository you expect, run `git remote -v` and `gh auth status` in the terminal you're working in.

### AI usage

Choose which services to show: Codex, Antigravity, Claude Code, or any combination. For Antigravity, you can also select the **Gemini** and **Claude and GPT** model groups independently.

Filter by the 5-hour or 7-day quota window, switch between **used** and **remaining** percentages, and show or hide progress bars and reset times.

The panel shows only the quota windows each service reports. For example, if Codex reports only a weekly limit, you won't see a 5-hour row. A header row names the percentage column (**Used** or **Left**) and the **Resets** column above the rows. Reset times show a countdown when within 24 hours (`in 32m`) and a local date and time otherwise. A dash (`—`) means the service didn't provide a value.

**Claude Code** is off by default; turn it on in settings. It has two modes:

- **Plan usage (%)**, shown like Codex with reset times. Claude Code reports your plan's 5-hour and 7-day usage only to its [status line](https://code.claude.com/docs/en/statusline) (Pro, Max, and Ultra plans, after the first response in a session), so add `claude-statusline.js` as your status line command in `~/.claude/settings.json`:

  ```json
  "statusLine": {
    "type": "command",
    "command": "node ~/.config/rex/rex-dev-extensions/claude-statusline.js"
  }
  ```

  If you already have a status line command, pass it as one quoted argument, and it keeps working with the same input: `node ~/.config/rex/rex-dev-extensions/claude-statusline.js 'your existing command'`. The script saves only the usage percentages and reset times, readable only by you, under `~/.cache/rex-dev-extensions/claude-usage/` (or under `$XDG_CACHE_HOME`), in one folder per Claude Code profile: a profile chosen with `CLAUDE_CONFIG_DIR` never shows another profile's usage, and the panel shows the profile of its own environment. Each new reading is a new file that is never changed, and older readings are removed once a newer one replaces them, so sessions running at once can't overwrite each other: within a window, usage only goes up, and a lower number counts only when a new window starts. A reading is dated by the last response its session received, so an idle session repeating old numbers never makes them look current. The numbers update while Claude Code runs; when the numbers on screen are more than 15 minutes old, the title says how old they are (for example, `Claude Code · data from 18m ago`), and a window past its reset time shows a dash, even before the panel refreshes.
- **Tokens**, used until that file exists. The panel totals the tokens in Claude Code's local session logs under `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`), including subagents, for the last 5 hours and 7 days, counting input, output, cache-write, and cache-read tokens. These are rolling windows rather than your plan's quota, so the rows show a count instead of a percentage. If a log can't be read (for example, a permission error), the panel shows an error instead of a smaller total.

### Local preferences

Each panel has its own language and display settings. The panels use built-in defaults until you save a change. The first time you save, the panel creates `github.json` or `usage.json` in the extension directory. Git ignores both files. If you edit one manually, press `r` in the corresponding panel to reload it.

## Updates and tests

From the extension directory, run `git pull --ff-only`, then `rex config check && rex config reload`. Close and reopen the panels to load the updated code.

To run the tests, use the following command from the extension directory. You don't need to sign in to GitHub or either AI service.

```sh
node --test test/*.test.js
```
