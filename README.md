<p align="left"><img src="docs/logo/B-g-monogram.svg" width="96" height="96" alt="Guild"></p>

# Guild

[English](README.md) · [繁體中文](README.zh.md) · [日本語](README.ja.md)

**A local-first guild of named specialists. `@mention` the exact seat you want — not another omniscient chat window.**

Local disk. Local daemon (`127.0.0.1:7420`). Your files and your models.

![Local AI Guild. @mention the right one.](docs/readme-cover-en.png)

![A local guild. @mention one adventurer.](docs/demo-hall-en-2026-08-31.gif)

## Open the hall

Requires [Node](https://nodejs.org) ≥ 22.19. One command, no clone:

```bash
npx @kevin5251984/guild web
```

Opens [http://127.0.0.1:7420](http://127.0.0.1:7420) (`--port <n>` changes the port; `--no-open` keeps your browser closed).

- **Static interactive preview** (no model, no tools): [jakevin.github.io/guild](https://jakevin.github.io/guild/)
- **3-minute video walkthroughs**: [English (1080p MP4)](https://github.com/Jakevin/guild/releases/download/v0.2.52/guild-intro-en.mp4) · [简体中文 (1080p MP4)](https://github.com/Jakevin/guild/releases/download/v0.2.52/guild-intro-zh-cn.mp4)

Contributing or reading the source? Check out with [pnpm](https://pnpm.io) 10.x:

```bash
pnpm i
pnpm test
pnpm dev
```

### First three moves

1. **Models (`/settings`)** — Guild ships with **OpenCode Free** wired by default (keyless prompts route to `opencode.ai`), or connect your own OAuth subscription / API key / local CLI and save a default. Without a ready model, seats cannot think or call tools.
2. **Open a channel** — Treat each channel as an open contract and put shared mission scope in `Channel.md`.
3. **Call one seat** — Start a line with `@pm` to lock scope or `@rd` to inspect the workspace. Replying directly to a message targets that seat automatically; leave out `@handle` and the last speaker continues. Avoid `@channel` unless you intentionally want the whole roster at once.

**Where state lives:** `GUILD_HOME` defaults to `~/.guild`. Rooms, threads, and execution trajectories are stored in `guild.sqlite` (WAL mode), while `SOUL.md`, `AGENT.md`, `POSITION.md`, skills, and verified `MEMORY.md` stay plain Markdown files on disk. The daemon (`guildd`) runs as a Cordis 4 app configured by `packages/daemon/cordis.yml` (`GUILD_*` environment variables take precedence).

---

## Why Guild

| Aspect | Typical single-window chat | Guild (`:7420`) |
|---|---|---|
| **Roles** | One overloaded context juggling planning, code, and ops | Named seats (`@infra`, `@pm`, `@rd`, `@design`, `@marketing`) with isolated skills & tools |
| **Turns** | Unstructured free-for-all | Targeted `@handle`, staged parallel waves, completion gates, and 1:1 handoff briefs |
| **Memory** | Unchecked chat history drift | Verified before saving to `MEMORY.md` when tools ran; `Channel.md` holds contract truth |
| **Isolation** | One giant thread | Branch a sub-quest from any message, or test seats in zero-memory incognito whispers |
| **Runtime** | Cloud SaaS lock-in | Loopback Node daemon + local stdio MCP + isolated Chrome profile snapshot |

![The hall: channels, roster, and a live thread.](docs/readme-hall-2026-08-29.png)

---

## Running the hall

- **Dispatch queues & staged waves.** Each channel tracks an active dispatch list so `@mentioned` seats answer cleanly and step off when done. Put numbered items in one message (`1. @design` / `2. @marketing`) to run them together in Wave 1; sequencing phrases such as `完成後`, `最後`, or `再交 @infra` defer later seats into subsequent waves until earlier steps complete. When one seat delegates via `@handle`, the handoff specification flows into a structured 1:1 brief rather than dumping the entire channel log. Naming an unstaffed handle never auto-hires anyone (each channel holds up to 6 seats, `#general` aside). `@all` / `@channel` / `@here` wake every seat in parallel and should stay the exception.
- **Guild Master orchestration.** One off-roster Guild Master can open channels, create or configure seats, and assign work without taking up a seat on any channel's active roster.
- **Live composer controls.** Reply to target a specific turn; press Enter while a turn runs to queue, or `Cmd/Ctrl+↩` to inject `<user_steer>` on the next round. **Pause** halts the active request while keeping the live turn bubble so you can switch models and Continue; **Stop** aborts that seat immediately. Attach up to 12 files via drag-drop, paste, or host attach picker (image previews stay UI-only; oversized files pass a workspace path so the model can `read` them). Type `/` to borrow a Workshop skill or subagent (`/slug`) for a single turn.
- **Branch a quest.** Open a branch from any message to investigate side paths without cluttering the parent thread. The child inherits the roster, `Channel.md`, and up to 20 recent messages; closing a branch can merge its verified `MEMORY.md` back upstream.
- **Incognito whisper.** Marked 1:1 whispers exclude `MEMORY.md` and `Channel.md` so you can probe `SOUL.md`, instructions, or tool behavior without writing anything back.
- **Schedules (`cronjob` & `#s/<id>`).** Schedule future hall turns in plain language (`in 30m`, `every 2h`, `0 9 * * *`) via a seat or sidebar sheet. A 60-second host ticker executes due jobs; each job exposes a `#s/<id>` sheet with pause, resume, and a test run returning directly to that hall. (Scheduled runs cannot schedule additional jobs.)
- **`/m` mobile hall.** Visit `http://127.0.0.1:7420/m` (or your LAN / Tailscale host) on mobile HTTP to read, reply, pause, steer, and stop active turns without desktop sidebars. Note: `/m` has no user login—anyone able to reach the bound address can act in the hall.

---

## Roster & models

- **Default roster of five:** `@infra` (Infra), `@pm` (Project Manager), `@rd` (RD), `@design` (Design), and `@marketing` (Marketing).
- **Hire more in `/studio`:** Author custom seats with `SOUL.md`, `AGENT.md`, and `POSITION.md` files, copy Markdown skills from host CLIs, and let a model select up to 8 relevant skills (falls back to local keyword matching when unwired).

![Roster of five named adventurers.](docs/readme-roster-2026-08-29.png)

### Supported model paths (`/settings`)

| Path | How it connects | Notes |
|---|---|---|
| **OpenCode Free** | Default keyless (`opencode.ai/zen/v1`) | Zero API key needed out of the box; prompts go to `opencode.ai` |
| **API Key providers** | Bring your own key / endpoint | OpenAI, Anthropic, xAI, Ollama (fully local), OpenRouter, or custom OpenAI/Anthropic-compatible base URLs |
| **OAuth subscriptions** | Built-in OAuth flow | ChatGPT Codex, Claude Pro/Max, Grok, GitHub Copilot, OpenRouter, Kimi Code, Pi Radius, Cline Pass |
| **Command Code** | Optional CLI / API key | Official `cmd login` loopback or API key; tries Provider API first with `/alpha/generate` fallback |
| **Antigravity (`agy`)** | Local `agy auth` CLI | Uses `agy models` (Gemini 3.8 Flash+); turns delegate tool execution cleanly through `agy` |
| **Route Groups & Reasoning** | Configurable in `/settings` | Chain fallback providers and pick model-supported reasoning effort (`minimal` / `low` / `medium` / `high`) + Fast mode |

---

## Workshop (`/library`) & MCP

Open `/library` for one unified workspace across three tabs:

| Tab | Role |
|---|---|
| **Skills** | Markdown SOPs attached to seats; the catalog exposes names + summaries only, and bodies load lazily when the model calls `skill`. |
| **Subagents** | Background workers invoked via `spawn` (results collected via `read_spawn`); read-only / bounded without nesting or MCP access. |
| **MCP** | Stdio tool servers shared across the hall — **not skills**. |

![Workshop: Skills, Subagents, and MCP.](docs/readme-workshop-2026-08-29.png)

### Host & guild stdio MCP

1. **Zero-import host discovery:** Guild automatically spawns stdio MCP servers already configured on your machine for Claude, Cursor, or Codex (`~/.claude.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`). **No import step** is required; entries in `{GUILD_HOME}/mcp.json` override same-named host entries.
2. **Add custom servers:** Workshop → MCP → [Add server](http://127.0.0.1:7420/mcp/add) writes `{GUILD_HOME}/mcp.json`. Live tools appear to seats as `mcp__server__tool` (caps: 40 tools per server, 80 total; 5-minute `tools/call` timeout; HTTP URL-only entries without a `command` are rejected).

![Host MCP is available in chat without an import step.](docs/readme-mcp-2026-08-29.png)

```json
{
  "mcpServers": {
    "echo": { "command": "node", "args": ["echo-mcp.mjs"] }
  }
}
```

To exclude host MCP servers, remove them from their host config or set `id: mcp` to `disabled: true` in `packages/daemon/cordis.yml`.

---

## The harness

One turn, one process: `@handle` → `chatReply` → `HarnessService.turn` → `runAgentLoop`.

- **System assembly:** `buildChatSystem` (`generate.ts`) layers identity (`@handle`), hall rules, host facts, tool catalog, turn skill/subagent summaries, `Channel.md`, verified `MEMORY.md`, and `SOUL.md` / `AGENT.md` / `POSITION.md` (`Channel.md` outranks `MEMORY.md`, and history compacts automatically before overflow).
- **Tool execution loop:** `runAgentLoop` (`harness.ts`) passes the tool catalog to the model. Text-only replies stop immediately; tool calls execute in parallel via `Promise.all`, append results, and continue up to the loop bound before requesting a final wrap-up answer. **There is no approval step** — tools run immediately under the seat's gate. Mid-turn messages inject `<user_steer>` on the next round, while **Pause** / **Stop** trigger the turn `AbortSignal`.
- **Tool gate (`gateTool`):**

| Mode | Scope (`run` / `write` / `read`) | MCP / `browser` / `image_gen` |
|---|---|---|
| `workspace_write` *(default)* | Confined to `GUILD_WORKSPACE` (or checkout), `/tmp`, `{GUILD_HOME}/cache` | Refused |
| `read_only` | `read`, `list`, `skill`, `spawn`, `read_spawn`, `cronjob` only | Refused |
| `full_access` *(opt-in)* | Full `$HOME` cwd and workspace access | Allowed |

- **Why Hermes is referenced:** Guild borrowed one shape, not a codebase. `browser.ts` snapshots your `last_used` Chrome profile into `~/.guild/browser-profile/chrome` so local browsing never attaches CDP directly to your live Chrome session (`Chrome 136+`). Everything else is Guild's own loop — not the Codex app-server harness, and not an OS container/jail.
- **Core daemon modules:** `packages/daemon/src/harness.ts` (loop & `gateTool`), `generate.ts` (`buildChatSystem`), `tools.ts` (tool executors & steer drain), `browser.ts` (profile snapshot), plus modular `handlers/`, `routes/`, `llm/`, `oauth/`, and `store/`.

---

## Security boundaries & what Guild is not

| Boundary | Behavior |
|---|---|
| **Default keyless model** | Prompts route to OpenCode Free (`opencode.ai`) until you wire Ollama or another provider in `/settings`. Details: [SECURITY.md](./SECURITY.md). |
| **Tool gate (`workspace_write`)** | Default unless `GUILD_SANDBOX` or `POSITION.md` overrides (`sandbox: full_access`). Filters tool paths and cwd inside Node; not Seatbelt or kernel isolation. |
| **Loopback & `/m`** | Binds `127.0.0.1` by default with `Origin` validation (foreign `Origin` refused), no user authentication. Rebinding to LAN/Tailscale exposes `/` and `/m` on that network. |
| **Host MCP** | Guild `mcp.json` and host Claude/Cursor/Codex configs spawn as your user under `full_access` with no import / consent prompt (`GET /mcp/*` masks env values as `***`). |
| **Chrome profile copy** | `browser` snapshots your Chrome logins by default; set `GUILD_BROWSER_REAL_PROFILE=0` to launch an empty profile. |

**Guild is not:** a Codex app-server harness · a passive task board · a chaotic group sortie (`@all` by habit) · a cloud SaaS account · an OS jail · `apps/desktop` (the web daemon is the primary product). Design drafts under `docs/` illustrate exploratory shapes rather than release notes.

## License

[MIT](./LICENSE)
