<p align="left"><img src="docs/logo/B-g-monogram.svg" width="96" height="96" alt="Guild"></p>

# Guild

[English](README.md) · [繁體中文](README.zh.md) · [日本語](README.ja.md)

**跑在你自己機器上的本機冒險者工會。用 `@handle` 點名你要的那一席——不要再開一個什麼都想包辦的聊天窗。**

Local-first · Your disk · Your models · `127.0.0.1:7420`

![本機 AI 工會，@你真正要指派的那位](docs/readme-cover-zh.png)

![本機冒險者工會。點名一人。](docs/demo-hall-en-2026-08-31.gif)

## 打開大廳

需要 [Node](https://nodejs.org) ≥ 22.19。一行啟動，不必 clone：

```bash
npx @kevin5251984/guild web
```

自動打開 [http://127.0.0.1:7420](http://127.0.0.1:7420)（可用 `--port <n>` 換埠號、`--no-open` 關閉自動開窗）。

- **靜態互動預覽**（無模型、無工具呼叫）：[jakevin.github.io/guild](https://jakevin.github.io/guild/)
- **約 3 分鐘介紹影片（1080p MP4）**：[简体中文配音版](https://github.com/Jakevin/guild/releases/download/v0.2.52/guild-intro-zh-cn.mp4) · [English 英文版](https://github.com/Jakevin/guild/releases/download/v0.2.52/guild-intro-en.mp4)

要閱讀或修改程式碼——請使用 [pnpm](https://pnpm.io) 10.x：

```bash
pnpm i
pnpm test
pnpm dev
```

### 上手三步驟

1. **設定模型（`/settings`）** — Guild 出廠預設即接好 **OpenCode Free** 免金鑰通道（提示詞送往 `opencode.ai`）；你也能連接自己的 OAuth 訂閱、貼上 API key 或啟用本機 CLI，並套用主模型。沒有可用模型前，席位無法思考或執行工具。
2. **開啟頻道** — 每個頻道都是一份公開委託契約；將共通目標與限制寫進 `Channel.md`。
3. **點名一席** — 在行首輸入 `@pm` 收斂目標與排期，或 `@rd` 檢視程式碼。直接「回覆」某一則訊息也會鎖定該席；沒點名時由上一位說話者接續。除非確定要全員同時處理，否則不要用 `@channel`。

**資料存放位置：** `GUILD_HOME` 預設為 `~/.guild`。頻道、對話與執行軌跡存在 `guild.sqlite`（WAL 模式）；角色與記憶（`SOUL.md`、`AGENT.md`、`POSITION.md`、技能與經核驗的 `MEMORY.md`）皆保持人類可讀寫的 Markdown 檔案。守護進程 `guildd` 基於 Cordis 4 組合外掛，設定位於 `packages/daemon/cordis.yml`（`GUILD_*` 環境變數優先權高於 YAML）。

---

## 為什麼需要 Guild

| 維度 | 常見單窗聊天 AI | Guild（`:7420`） |
|---|---|---|
| **角色分工** | 規劃、寫碼、維運全擠在同一條上下文 | 常駐五席編制（`@infra`、`@pm`、`@rd`、`@design`、`@marketing`），工具與技能各自隔離 |
| **派工秩序** | 全員搶答或指令互蓋 | 精準 `@mention`、編號同波並行、階段完成門控與結構化 1:1 交辦簡報 |
| **長期記憶** | 未經查證的猜測直接汙染紀錄 | 跑過工具的回合先經核驗才寫入 `MEMORY.md`；`Channel.md` 作為頻道共同契約 |
| **探索隔離** | 分支任務把主對話洗版 | 任一則訊息直接開支線分支；或開「無痕密談」零記憶試測角色設定 |
| **運行架構** | 綁定雲端帳號與工作區 | 本機 Node Daemon＋直接橋接宿主 stdio MCP＋隔離版 Chrome 登入快照 |

![大廳：委託、編制與即時對話。](docs/readme-hall-2026-08-29.png)

---

## 據點怎麼運轉

- **派工清單、分波調度與公會會長。** 每個頻道維護一份派工 List，`@mention` 會登記待辦並在完成當輪後退出。同一則訊息中的編號項目（如 `1. @design` / `2. @marketing`）會在同一波並行執行；出現 `完成後`、`最後` 或 `再交 @infra` 等順序詞則會自動排進下一波並等待前序落定。席位間以 `@handle` 交棒時，規格會寫入雙方的 1:1 交辦紀錄，讓下一席直接照 brief 開工。點名不在場的 handle 不會擅自拉人入席；每個據點最多編制 6 席（`#general` 除外）。新版**公會會長（Guild Master）**負責開頻道、建席位與協調派工，且不佔據任何據點名額。
- **輸入框與即時介入。** 回覆特定訊息即可指定該席作答並標出所指內容；回合執行中按 Enter 排隊，按 `Cmd/Ctrl+↩` 直接在下一輪注入 `<user_steer>` 引導。按**暫停**可停下當前請求並保留氣泡（方便換模型後接續），按**停止**立即中止執行。支援拖放、貼上或宿主選檔器附加最多 12 個附件（圖片懸停預覽僅供介面查看，超大檔案則轉傳路徑供席位自行 `read`）。輸入 `/` 可為單一回合臨時借用工坊裡的技能或子代理（`/slug`）。
- **分支委託（Branch Quest）。** 從任意一則訊息切出子分支探索支線問題，避免弄亂主線。子分支繼承編制、`Channel.md` 與最近 20 則訊息；結案關閉時可選擇將 `MEMORY.md` 摘要合併回父頻道。
- **無痕密談（Incognito Whisper）。** 1:1 密談標記無痕時不會帶入 `MEMORY.md` 與 `Channel.md`，適合純淨測試 `SOUL.md` 聲線與工具行為，結束後不寫回任何記憶檔案。
- **定時排程（`cronjob` 與 `#s/<id>`）。** 透過席位或側欄建立自然語意排程（`in 30m`、`every 2h`、`0 9 * * *`）。本機 60 秒 ticker 到點喚醒對應頻道；每筆任務皆有獨立 `#s/<id>` 面板可暫停、恢復或一鍵測試並回流大廳（排程執行本身無法再排新排程）。
- **`/m` 行動大廳。** 手機或區網瀏覽器打開 `http://127.0.0.1:7420/m`（或 Tailscale 位址），即可於輕量介面閱讀訊息、回覆、暫停、引導與中止，不帶桌面端繁重面板（注意 `/m` 不設登入驗證，同網段可連線至此埠號者皆可直接操作）。

---

## 編制與模型

- **預設常駐五席：** `@infra`（基建）、`@pm`（專案經理）、`@rd`（研發）、`@design`（美術設計）、`@marketing`（行銷）。
- **在 Bot Studio（`/studio`）招募：** 以 `SOUL.md`、`AGENT.md`、`POSITION.md` 定義新席位、從本機 CLI 複製 Markdown 技能，並可請模型為該席自動挑選出最多 8 項技能（未接模型時退回本機關鍵字比對）。

![編制：五位有名字的冒險者。](docs/readme-roster-2026-08-29.png)

### 支援的模型連線路徑（`/settings`）

| 通道類型 | 連線方式 | 說明 |
|---|---|---|
| **OpenCode Free** | 預設免金鑰（`opencode.ai/zen/v1`） | 開箱即用免 API Key，提示詞經由 `opencode.ai` 處理 |
| **API Key 自備供應商** | 貼上金鑰與端點 | 支援 OpenAI、Anthropic、xAI、Ollama（純本機推論）、OpenRouter 或自訂相容端點 |
| **OAuth 訂閱帳號** | 內建授權登入 | ChatGPT Codex、Claude Pro/Max、Grok、GitHub Copilot、OpenRouter、Kimi Code、Pi Radius、Cline Pass |
| **Command Code** | `cmd login` 或 API Key | 優先走官方 Provider API，遇到權限層限制自動退回 `/alpha/generate` |
| **Antigravity (`agy`)** | 本機 `agy auth` CLI | 讀取 `agy models` 清單（Gemini 3.8 Flash 以上），回合由 `agy` 自主執行工具 |
| **路由群組與推理檔位** | `/settings` 設定 | 支援多模型容錯備援鏈，以及依模型能力切換推理強度（`minimal` / `low` / `medium` / `high`）與 Fast 模式 |

---

## 工坊（`/library`）與 MCP

開啟 `/library`，一頁管理三類核心資源：

| 分頁 | 用途 |
|---|---|
| **技能（Skills）** | 掛載於席位的 Markdown 指引；系統目錄僅暴露名稱與摘要，正文須待模型呼叫 `skill` 才按需載入。 |
| **子代理（Subagents）** | 對話中以 `spawn` 委派（並用 `read_spawn` 收回報告）的背景工作者；有回合上限、不可套娃且不帶 MCP。 |
| **MCP** | 共用於整個大廳的 stdio 工具伺服器——**並非技能**，請勿混入技能庫。 |

![工坊：技能、子代理與 MCP。](docs/readme-workshop-2026-08-29.png)

### 本機與自訂 stdio MCP

1. **宿主設定直接生效：** 偵測本機 Claude / Cursor / Codex 已配置的 stdio MCP（`~/.claude.json`、`~/.cursor/mcp.json`、`~/.codex/config.toml`），**免匯入、直接 spawn**（若 `{GUILD_HOME}/mcp.json` 有同名設定則由 Guild 份覆寫）。
2. **手動新增：** 工坊 → MCP → [連接伺服器](http://127.0.0.1:7420/mcp/add) 寫入 `{GUILD_HOME}/mcp.json`。啟動後工具會以 `mcp__server__tool` 暴露給所有席位（單 server 上限 40 工具、合計 80 工具，單次 `tools/call` 超時 5 分鐘；僅填 URL 而無 `command` 會被拒絕）。

![本機 MCP 免匯入，可直接在對話中使用。](docs/readme-mcp-2026-08-29.png)

```json
{
  "mcpServers": {
    "echo": { "command": "node", "args": ["echo-mcp.mjs"] }
  }
}
```

若不想帶入特定宿主 MCP，可從原軟體設定移除，或在 `packages/daemon/cordis.yml` 將 `id: mcp` 設為 `disabled: true` 整組停用。

---

## Harness 是怎麼跑的

一回合、一條進程：`@handle` → `chatReply` → `HarnessService.turn` → `runAgentLoop`。

- **Prompt 組裝：** `buildChatSystem`（`generate.ts`）依序疊加身份（`@handle`）、大廳規則、本機環境事實、工具清單、技能／子代理目錄摘要、`Channel.md`、經核驗的 `MEMORY.md`，最後接 `SOUL.md` / `AGENT.md` / `POSITION.md`（`Channel.md` 優先於 `MEMORY.md`，過長歷史會先壓縮）。
- **工具迴圈：** `runAgentLoop`（`harness.ts`）帶著工具目錄詢問模型；純文字回覆直接結束，若含工具呼叫則透過 `Promise.all` 並發執行並將結果回填繼續問，直到觸及安全上限時改要最終結語。整個過程**沒有審批步驟**，符合閘門權限的工具會直接執行；進行中送入 `<user_steer>` 會在下一輪注入，暫停或停止則觸發該席 `AbortSignal`。
- **權限閘門（`gateTool`）：**

| 模式 | `run` / `write` / `read` 範圍 | MCP / `browser` / `image_gen` |
|---|---|---|
| `workspace_write` *（預設）* | 鎖定於 `GUILD_WORKSPACE`（或目前專案目錄）、`/tmp`、`{GUILD_HOME}/cache` | 拒絕 |
| `read_only` | 僅允許 `read`、`list`、`skill`、`spawn`、`read_spawn`、`cronjob` | 拒絕 |
| `full_access` *（主動開啟）* | 開放 `$HOME` 工作目錄與完整讀寫 | 放行 |

- **為什麼會提到 Hermes：** 我們借的是一個形，不是 codebase。`browser.ts` 參考了 Hermes 讓本機代理操作瀏覽器卻不劫持你正在用的 Chrome 之設計——絕不對使用中的 Chrome 開 CDP（Chrome 136+），而是將 `last_used` 快照到 `~/.guild/browser-profile/chrome` 再驅動複本。除此之外，回合迴圈完全由 Guild 自行實作——這不是 Codex app-server 的 harness，也不是系統級 sandbox。
- **核心模組分佈：** `packages/daemon/src/harness.ts`（迴圈與 `gateTool`）、`generate.ts`（系統組裝）、`tools.ts`（工具與 steer 排空）、`browser.ts`（Chrome 快照），以及模組化後的 `handlers/`、`routes/`、`llm/`、`oauth/` 與 `store/`。

---

## 安全邊界與「Guild 不是什麼」

| 邊界項目 | 現行機制 |
|---|---|
| **預設模型路由** | 未配置自有金鑰或訂閱時，預設走 OpenCode Free（`opencode.ai`）；要純離線本機推論請於 `/settings` 接入 Ollama。詳見 [SECURITY.md](./SECURITY.md)。 |
| **閘門不等於 OS 沙箱** | 預設 `workspace_write`（可由 `GUILD_SANDBOX` 或角色 `POSITION.md` 覆寫 `sandbox: full_access`）；只過濾工具參數與 cwd，並非 Seatbelt 或作業系統隔離。 |
| **網路與 `/m` 無登入驗證** | 預設僅監聽 `127.0.0.1` 並檢查 `Origin`（拒絕外站跨站請求）；若改綁區網或 Tailscale，同網段裝置都能免密碼開啟 `/` 與 `/m`。 |
| **宿主 MCP 直接生效** | Guild `mcp.json` 與本機 Claude / Cursor / Codex 設定會以目前使用者權限 spawn（僅 `full_access` 下暴露給模型），沒有匯入、沒有同意步驟；HTTP 回傳會把環境變數值遮罩為 `***`。 |
| **Chrome 登入快照** | `browser` 預設帶你的 Chrome 登入；若要乾淨空環境，請設定 `GUILD_BROWSER_REAL_PROFILE=0`。 |

**Guild 不是什麼：** 不是 Codex harness · 不是被動任務看板 · 不是一擁而上的派對出征（`@all` 只是例外）· 不是雲端帳號服務 · 不是作業系統級牢籠 · 不是 `apps/desktop`（產品本體為 web daemon）。`docs/` 下的設計稿僅紀錄演化構想，並非版本變更日誌。

## 授權

[MIT](./LICENSE)
