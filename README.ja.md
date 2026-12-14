<p align="left"><img src="docs/logo/B-g-monogram.svg" width="96" height="96" alt="Guild"></p>

# Guild

[English](README.md) · [繁體中文](README.zh.md) · [日本語](README.ja.md)

**自分のマシン上で動くローカル冒険者ギルド。欲しい一席を `@handle` で指名する — 何でも屋のチャット窓は、もういらない。**

Local-first · Your disk · Your models · `127.0.0.1:7420`

![ローカル AI ギルド。正しい一人を @mention。](docs/readme-cover-ja.png)

![ローカルのギルド。ひとり指名。](docs/demo-hall-en-2026-08-31.gif)

## 拠点をひらく

[Node](https://nodejs.org) ≥ 22.19 があれば 1 行で起動（clone 不要）：

```bash
npx @kevin5251984/guild web
```

[http://127.0.0.1:7420](http://127.0.0.1:7420) が開きます（`--port <n>` でポート変更、`--no-open` でブラウザ起動を抑止）。

- **静的プレビュー**（モデル・ツール呼び出しなし）：[jakevin.github.io/guild](https://jakevin.github.io/guild/)
- **3 分紹介動画（1080p MP4）**：[English 版](https://github.com/Jakevin/guild/releases/download/v0.2.52/guild-intro-en.mp4) · [簡体中国語版](https://github.com/Jakevin/guild/releases/download/v0.2.52/guild-intro-zh-cn.mp4)

コードを読む・変更する場合は [pnpm](https://pnpm.io) 10.x でチェックアウト：

```bash
pnpm i
pnpm test
pnpm dev
```

### 最初の 3 ステップ

1. **モデル（`/settings`）** — 既定でキーレスの **OpenCode Free** が組み込まれています（プロンプトは `opencode.ai` へ送信）。手持ちの OAuth サブスクや API key、ローカル CLI を繋いで既定モデルに設定することもできます。使えるモデルが無い間は思考もツール実行も行えません。
2. **チャンネルを開く** — チャンネルは結案していない依頼書です。共有目的と制約は `Channel.md` に書きます。
3. **1 席だけ指名する** — 行頭に `@pm` を置けばスコープ整理、`@rd` ならリポジトリ確認。特定メッセージへの返信でもその席へ届き、無指定なら直前の発言者が続けます。`@channel` の全員一斉呼び出しは原則避けてください。

**データの保存先：** `GUILD_HOME`（既定 `~/.guild`）。部屋・メッセージ・trajectory は `guild.sqlite`（WAL）に記録され、`SOUL.md` / `AGENT.md` / `POSITION.md` / スキル / 検証済み `MEMORY.md` はプレーンな Markdown ファイルのまま保持されます。デーモン `guildd` は `packages/daemon/cordis.yml` でプラグイン構成を行う Cordis 4 アプリです（`GUILD_*` 環境変数が優先）。

---

## Guild の特徴

| 項目 | 一般的な単一チャット AI | Guild（`:7420`） |
|---|---|---|
| **役割分担** | 設計・実装・運用が 1 本の履歴で混線 | 名前付きの 5 席（`@infra` / `@pm` / `@rd` / `@design` / `@marketing`）でツールとスキルを分離 |
| **進行制御** | 無秩序な割り込みや前提の上書き | `@handle` 指名、番号付き並列ウェーブ、完了ゲート、1:1 の引き継ぎブリーフ |
| **長期記憶** | 未検証の推測が履歴へ紛れ込む | ツール実行ターンは検証を通過したものだけ `MEMORY.md` に保存。`Channel.md` が最上位契約 |
| **隔離機能** | 1 スレッドが肥大化 | 任意メッセージから分岐クエスト作成、または記憶ゼロの「無痕密談」で人格テスト |
| **実行基盤** | クラウド専有・SaaS ロックイン | ローカル Node デーモン + ホスト stdio MCP 直結 + 分離 Chrome スナップショット |

![拠点：チャンネル、ロスター、会話。](docs/readme-hall-2026-08-29.png)

---

## 拠点のまわし方

- **ディスパッチキュー・波状処理・ギルドマスター。** 各クエストは作業リストを持ち、`@mention` で登録された席だけが応答してターン終了で離脱します。同一メッセージ内の番号付き項目（`1. @design` / `2. @marketing`）は同じ第 1 波で並列実行され、`完成後` / `最後` / `再交 @infra` などの区切りで次波へ待ち合わせます。ボット間で `@handle` を渡す際は 1:1 の引き継ぎブリーフが自動生成されるため、次席は全ログではなく要件だけで動けます。名簿外の `@handle` を呼んでも勝手には入席しません（1 拠点の上限は `#general` を除き 6 席）。**ギルドマスター**はどの名簿にも入らず、チャンネル開設・席の作成・仕事配分を担当します。
- **入力欄の操作。** メッセージへの返信で宛先と文脈を指定でき、実行中に Enter を押せばキュー投入、`Cmd/Ctrl+↩` で次ラウンドに `<user_steer>` を即時差し込みます。**一時停止**は生バブルを残したままモデルを切り替えて続行でき、**停止**はその席を直ちに中断します。ドラッグ＆ペーストまたは添付メニューから最大 12 ファイルまで添付可能（画像プレビューは UI 限定、サイズ超過時はパスのみ渡してモデルが `read` します）。入力欄で `/` を押すと、Workshop のスキルやサブエージェント（`/slug`）を 1 回合だけ借りられます。
- **クエスト分岐（Branch）。** 任意のメッセージからサブブランチを分岐し、本線を汚さず検証できます。子ブランチはロスター・`Channel.md`・直近 20 件を引き継ぎ、クローズ時に検証済み `MEMORY.md` を親へマージできます。
- **無痕の密談（Incognito）。** `MEMORY.md` も `Channel.md` も読み込まず、一切書き戻さない 1:1 密談で、`SOUL.md` のトーンや指示単体の挙動を試せます。
- **スケジュール（`cronjob` & `#s/<id>`）。** 席へ頼むかサイドバーから自然言語（`in 30m`、`every 2h`、`0 9 * * *`）で予約できます。60 秒周期のホスト ticker が実行し、各ジョブは `#s/<id>` シートで一時停止・再開・テスト実行（結果はその拠点へ返送）が可能です（cron 実行中からの再予約は不可）。
- **`/m` モバイル拠点。** スマホなどから `http://127.0.0.1:7420/m`（または LAN / Tailscale）を開くと、閲覧・返信・一時停止・steer・停止を軽量 UI で操作できます（`/m` には認証が無いため、そのポートに到達できる端末からは操作可能です）。

---

## ロスターとモデル

- **既定の 5 席：** `@infra`（インフラ）、`@pm`（PM）、`@rd`（RD）、`@design`（デザイン）、`@marketing`（マーケティング）。
- **Bot Studio（`/studio`）で追加：** `SOUL.md` / `AGENT.md` / `POSITION.md` で新席を編成し、ローカル CLI から Markdown スキルをコピー。最大 8 件までのスキルをモデルに自動選定させることもできます（未接続時はローカル照合）。

![ロスター：名前のある五人の冒険者。](docs/readme-roster-2026-08-29.png)

### 対応モデル経路（`/settings`）

| 経路 | 接続方法 | 備考 |
|---|---|---|
| **OpenCode Free** | 既定キーレス（`opencode.ai/zen/v1`） | API key 不要で即開始可能（プロンプトは `opencode.ai` へ送信） |
| **API Key プロバイダ** | キー・ベース URL 指定 | OpenAI、Anthropic、xAI、Ollama（完全ローカル）、OpenRouter、任意互換エンドポイント |
| **OAuth サブスク** | アプリ内 OAuth 連携 | ChatGPT Codex、Claude Pro/Max、Grok、GitHub Copilot、OpenRouter、Kimi Code、Pi Radius、Cline Pass |
| **Command Code** | `cmd login` または API key | 公式 Provider API を試行し、必要に応じて `/alpha/generate` へフォールバック |
| **Antigravity (`agy`)** | ローカル `agy auth` CLI | `agy models`（Gemini 3.8 Flash 以上）を読み込み、`agy` 側でツールを実行 |
| **ルートグループ・推論設定** | `/settings` で設定 | 複数経路のフォールバック連鎖、モデル対応の推論強度（`minimal` / `low` / `medium` / `high`）・Fast モードに対応 |

---

## 工房（`/library`）と MCP

`/library` で 3 つのタブを一元管理します：

| タブ | 役割 |
|---|---|
| **Skills** | 席に持たせる Markdown 手順書。カタログには名前と要約だけを載せ、本文はモデルが `skill` を呼んだときだけ遅延読み込みします。 |
| **Subagents** | チャットが `spawn` で呼び出す調査用バックグラウンドワーカー（`read_spawn` で結果取得）。ネスト不可・MCP ツール無し。 |
| **MCP** | 拠点全体で使う stdio ツールサーバ。**スキルではありません。** |

![工房：Skills、Subagents、MCP。](docs/readme-workshop-2026-08-29.png)

### ホスト＆ギルド stdio MCP

1. **インポート不要で直結：** このマシンの Claude / Cursor / Codex に設定済みの stdio MCP（`~/.claude.json`、`~/.cursor/mcp.json`、`~/.codex/config.toml`）を **import なしで spawn** します（`{GUILD_HOME}/mcp.json` の同名エントリがあればそちらが優先）。
2. **カスタムサーバ追加：** Workshop → MCP → [Add server](http://127.0.0.1:7420/mcp/add) から `{GUILD_HOME}/mcp.json` に保存すると、全席から `mcp__server__tool` で呼び出せます（上限：サーバあたり 40 ツール・合計 80、`tools/call` timeout 5 分、`command` 無しの URL のみは拒否）。

![ホスト側 MCP は import なしでチャットから使える。](docs/readme-mcp-2026-08-29.png)

```json
{
  "mcpServers": {
    "echo": { "command": "node", "args": ["echo-mcp.mjs"] }
  }
}
```

特定のホスト側 MCP を除外するには元設定から外すか、`packages/daemon/cordis.yml` で `id: mcp` を `disabled: true` にして無効化できます。

---

## ハーネスのまわし方

1 回合、1 プロセス：`@handle` → `chatReply` → `HarnessService.turn` → `runAgentLoop`。

- **プロンプト構築：** `buildChatSystem`（`generate.ts`）が識別子（`@handle`）、拠点ルール、ローカル環境、ツール一覧、スキル／サブエージェント要約、`Channel.md`、検証済み `MEMORY.md`、`SOUL.md` / `AGENT.md` / `POSITION.md` の順で積み上げます（`Channel.md` が `MEMORY.md` に優先し、長い履歴は送信前に圧縮）。
- **ツールループ：** `runAgentLoop`（`harness.ts`）がツールカタログ付きで推論し、ツール呼び出しが無ければそのまま終了。ツール要求があれば `Promise.all` で並列実行して結果を履歴へ戻し、上限ラウンドに達したら最終まとめを求めます。**承認ステップは無い**ためゲートを通るツールは即時実行され、実行中の介入は次ラウンドに `<user_steer>` として入り、一時停止・停止時は `AbortSignal` が発行されます。
- **ツールゲート（`gateTool`）：**

| モード | `run` / `write` / `read` の範囲 | MCP / `browser` / `image_gen` |
|---|---|---|
| `workspace_write` *（既定）* | `GUILD_WORKSPACE`（またはリポジトリ）、`/tmp`、`{GUILD_HOME}/cache` に限定 | 拒否 |
| `read_only` | `read` / `list` / `skill` / `spawn` / `read_spawn` / `cronjob` のみ | 拒否 |
| `full_access` *（オプトイン）* | `$HOME` を cwd とする全アクセス許可 | 許可 |

- **なぜ Hermes の名前を出すのか：** 借りたのは形ひとつで、codebase ではないためです。`browser.ts` は起動中の実 Chrome（Chrome 136+）へ直接 CDP 接続せず、`last_used` プロファイルを `~/.guild/browser-profile/chrome` へ複製してから操作する点だけを踏襲しています。ハーネス本体は Guild 独自実装であり、Codex app-server のハーネスではない、また OS コンテナでもありません。
- **主要ソース構成：** `packages/daemon/src/harness.ts`（ループ・`gateTool`）、`generate.ts`（システム組立）、`tools.ts`（実行と steer 制御）、`browser.ts`（Chrome スナップショット）、および `handlers/`、`routes/`、`llm/`、`oauth/`、`store/` モジュール群。

---

## セキュリティ境界と Guild でないもの

| 境界 | 動作仕様 |
|---|---|
| **既定のキーレス経路** | API key や OAuth 未設定時は `opencode.ai`（OpenCode Free）を利用します。完全ローカル運用には `/settings` で Ollama を接続してください（詳細：[SECURITY.md](./SECURITY.md)）。 |
| **ゲートは OS 隔離ではない** | 既定の `workspace_write`（`GUILD_SANDBOX` または `POSITION.md` の `sandbox:` で上書き可）は Node 内でパスと cwd を絞るのみで、Seatbelt やカーネル隔離ではありません。 |
| **ループバックと `/m`** | 既定は `127.0.0.1` にバインドし `Origin` を検証（外部 `Origin` は拒否）。ユーザー認証は無いため、LAN や Tailscale に公開すると到達可能な全員が `/` と `/m` を操作できます。 |
| **ホスト MCP の自動起動** | Guild `mcp.json` とホストの Claude / Cursor / Codex 設定を import も同意プロンプトも無いままあなたとして spawn します（`full_access` 時のみ有効、HTTP 応答では env 値を `***` でマスク）。 |
| **Chrome ログインコピー** | `browser` は既定で Chrome のログインをスナップショットします。空プロファイルにする場合は `GUILD_BROWSER_REAL_PROFILE=0` を設定してください。 |

**Guild ではないもの：** Codex app-server ハーネス · 受動的なタスクボード · 全員突撃のパーティー出撃 · クラウドアカウントサービス · OS ジェイル · `apps/desktop`（製品 UI 本体は web daemon です）。`docs/` 内の設計書は将来の構想案であり変更履歴ではありません。

## ライセンス

[MIT](./LICENSE)
