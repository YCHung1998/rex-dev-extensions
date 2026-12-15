# Rex Dev Extensions

在 [Rex](https://www.superlogical.com/rex/docs) 的工作分頁旁，直接查看目前 GitHub repo 的 Issues、PRs，以及 Codex 和 Antigravity 的用量。兩個面板可分開開啟，也可以在右側上下排列，不會搶走工作終端的焦點。

## 快速安裝

以下以 macOS 為例。需要 Rex、Git 和 Node.js（建議使用 Node.js 24），不需要 `npm install`。請確認 Rex 終端能執行 `rex`、`git`、`node` 和你要使用的 CLI。

| 功能 | 需要的工具 | 登入方式 |
| --- | --- | --- |
| GitHub Issues 和 PRs | [GitHub CLI](https://cli.github.com/) | `gh auth login` |
| Codex 用量 | 支援 `codex app-server --stdio` 的 Codex CLI | `codex login`，使用 ChatGPT 帳號 |
| Antigravity 用量 | 支援 `agy usage --json` 的 Antigravity CLI | `agy login` |

只需登入要使用的服務。面板沿用各 CLI 的登入狀態，不需要把 token 寫進設定檔。

### 1. 下載擴充套件

```sh
git clone https://github.com/i-am-harveyt/rex-dev-extensions.git "$HOME/.config/rex/rex-dev-extensions"
```

### 2. 載入面板

將以下內容**加到** Rex 的 `~/.config/rex/init.lua`，保留原本的設定。若你使用自訂設定路徑，請修改 [Rex 實際載入的檔案](https://www.superlogical.com/rex/docs/customize/config)。

```lua
dofile(os.getenv("HOME") .. "/.config/rex/rex-dev-extensions/rex-dev-panels.lua")
rex.bind("cmd+alt+p", "dev_panels")
rex.bind("cmd+shift+g", "github_inbox")
rex.bind("cmd+shift+u", "ai_usage")
```

如果已經下載到其他位置，只需調整 `dofile` 的路徑。快捷鍵有衝突時，可以修改或省略對應的 `rex.bind`。

### 3. 檢查並套用

```sh
rex config check && rex config reload
```

在 Rex 終端切換到一個 GitHub repo，按 **⌘⌥P** 或執行 `rex do dev_panels`。

## 開啟與關閉

| 快捷鍵 | Rex 指令 | 功能 |
| --- | --- | --- |
| `⌘⌥P` | `rex do dev_panels` | 開啟兩個面板；只開了一個時補上另一個，兩個都開啟時一起關閉 |
| `⌘⇧G` | `rex do github_inbox` | 切換 GitHub 面板 |
| `⌘⇧U` | `rex do ai_usage` | 切換用量面板 |

面板以分頁為單位開關。點一下要操作的面板，再使用以下按鍵：

| 按鍵 | 功能 |
| --- | --- |
| `s` | 開啟目前面板的設定選單 |
| `↑` / `↓` 或 `k` / `j` | 選取 GitHub 項目，或捲動用量清單 |
| `Tab` 或 `←` / `→` | 在 Issues 和 PRs 之間切換 |
| `Enter` | 在預設瀏覽器開啟選取的 GitHub 項目（使用 macOS 的 `open`） |
| `r` | 重新讀取設定並更新資料；平時每兩分鐘自動更新 |
| `q` 或 `Esc` | 關閉目前面板 |

## 面板設定

在任一面板按 **`s`**，用 `↑` / `↓` 選擇項目，`←` / `→` 或空白鍵切換。按 **`Enter` 儲存並套用**；按 `Esc`、`q` 或再按一次 `s` 放棄變更。

### GitHub

只顯示目前 repo 尚未關閉的 Issues 和 PRs，各最多 30 筆。面板跟隨同一分頁中最近聚焦的工作終端，切換目錄或工作窗格時會更新。移到面板本身時，仍會追蹤原來的工作終端。

- 可分別開關 Issues、PRs、編號和距上次更新的時間。關閉後兩項可以讓每筆只佔一行。
- 以 `origin` 為準；沒有 `origin` 時，只有在恰好有一個 remote 的情況下才使用它。支援 GitHub.com 的 HTTPS、SSH 和指向 GitHub.com 的 SSH 別名。
- 不在 GitHub repo 時不會列出其他專案。若看不到預期的清單，可在工作終端用 `git remote -v` 和 `gh auth status` 確認來源與登入帳號。

### AI 用量

可選擇 Codex、Antigravity，以及 Antigravity 的 Gemini、Claude and GPT 模型群組。也可以篩選 5 小時或 7 天的額度，切換**已用**與**剩餘**百分比，或隱藏進度條和重設時間。

只顯示服務實際回報的額度週期。例如 Codex 帳號只有週額度時，不會補上一筆 5 小時額度。重設時間以本機時區顯示，`—` 表示服務未提供該數值。

### 本機偏好

兩個面板可獨立選擇繁體中文或英文。首次執行使用內建預設值，第一次儲存變更後，會在擴充套件目錄建立 `github.json` 或 `usage.json`。這兩個檔案由 Git 忽略，不會隨一般提交分享。手動編輯後，在對應面板按 `r` 重新載入。

## 更新與測試

在擴充套件目錄執行 `git pull --ff-only`，再執行 `rex config check && rex config reload`。關閉並重新開啟面板，讓它載入新版程式。

執行測試不需要登入 GitHub 或 AI 服務：

```sh
node --test test/panel.test.js
```
