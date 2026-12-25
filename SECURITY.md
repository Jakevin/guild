# Security

**Default sandbox is `workspace_write`:** `run` / `write` stay in the workspace (plus `/tmp` and `{GUILD_HOME}/cache`). MCP, `browser`, `computer`, `image_gen`, and `tts` are refused. It is still a tool gate, not an OS jail — a `run` whose cwd is inside the workspace can `cat ~/.npmrc`. Opt in to `full_access` (`GUILD_SANDBOX` or Position `sandbox: full_access`) for the unsandboxed shell. Treat Guild as a workshop / experiment, not as something you point at untrusted prompts, untrusted repos, or a machine you cannot afford to lose files on.

## What ships today

Guild bots can call local tools. The process is `guildd` running as **you**.

| Tool | What it actually does |
|---|---|
| `run` | `execFile($SHELL, ["-lc", command])`. Default cwd is the workspace (`GUILD_WORKSPACE` or this checkout). `full_access` uses `$HOME`. No default wall-clock (Pi bash: optional `timeout` in seconds). User Stop aborts. |
| `write` | Writes any path the process can write. Creates parent folders. |
| `read` / `list` | Read any path the process can read. |
| `skill` / `spawn` / `image_gen` | In-process. `spawn` cannot nest. Read-only subagents cannot `write`. |
| `browser` | Local Chrome/Chromium/Edge/Brave over CDP. Navigation blocks loopback, RFC1918, CGNAT, link-local / cloud metadata IPs, and DNS resolutions pointing to them by default (`GUILD_BROWSER_ALLOW_PRIVATE=1` opts in for local dev). Default (`GUILD_BROWSER_REAL_PROFILE=1`): snapshots the **active** Chrome profile (`Local State` → `last_used`) into `{GUILD_HOME}/browser-profile/chrome/` (cookies/logins via sqlite backup; dir mode `0700`) and drives **that copy**. Never opens the live profile (Chrome 136+). Set `GUILD_BROWSER_REAL_PROFILE=0` for a throwaway profile (no logins); turning it off deletes the snapshot. Windows: Chrome must be fully quit or the cookie DB is locked. |
| MCP (`mcp__server__tool`) | `guildd` spawns a **stdio child as you** or connects to a **Streamable HTTP** (`http`/`https`) endpoint (`MCP-Protocol-Version: 2025-11-25`). Sources: `{GUILD_HOME}/mcp.json` **and** host Claude / Cursor / Codex configs (`~/.claude.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`). Same-name `mcp.json` wins; leftover host row is skipped. **No import / consent prompt** — host servers are live as soon as `guildd` lists tools (set `GUILD_ALLOW_HOST_MCP=0` to disable live host MCP while keeping `mcp.json`). Env is inherited, then overlayed with that server's `env`; HTTP `headers` interpolate `${VAR}` from `env`/`process.env`. Image/audio/blob tool outputs spill to `{GUILD_HOME}/cache/mcp-media/` (dir `0700`, file `0600`). Timeout 5 minutes. Caps: 40 tools per server, 80 total. Filtered `mcpTools` forward to subagents only under `full_access` and non-`readOnly`. |
| Hooks (`hooks.json`) | Optional `{GUILD_HOME}/hooks.json` configures `PreToolUse` / `PostToolUse` shell commands (JSON stdin, default 10s timeout). On `PreToolUse`, exit `2` or `{ "decision": "deny" }` blocks the tool call; stdout hints append as non-blocking context. Commands run as **you** with the daemon's environment. |
| Undo checkpoints | Before `write` overwrites or creates a file, Guild snapshots up to 50 files per room (≤ 2 MB each) under `{GUILD_HOME}/checkpoints/` (dir `0700`, files `0600`). **This covers `write` only — it does NOT snapshot or undo `run` shell side effects.** |

The only hard refusals in `run` are a narrow `rm -rf /` pattern and `mkfs`. That is not an OS jail.

MCP blast radius is larger than a skill: it is another process with your uid, your env, and whatever the server binary does. **Host MCP is live without importing** — anything already wired for Claude / Cursor / Codex is listed, and spawned on bot turns under `full_access`. The default `workspace_write` seat does not get those tools. To keep a host server out of Guild, remove it from the host file. Setting `id: mcp` to `disabled: true` in `packages/daemon/cordis.yml` unloads Guild MCP entirely (`GET /mcp/servers` is empty; mutating routes 503), including `mcp.json`. It does **not** sandbox `run` / `write`.

### Optional sandbox (`GUILD_SANDBOX`)

Names match Codex: `read_only` | `workspace_write` | `full_access`. Unset = `workspace_write`, unless the bot's POSITION.md has a `sandbox:` line (`GUILD_SANDBOX` still wins).

| Mode | `run` / `write` | MCP / `image_gen` / `browser` / `computer` / `tts` |
|---|---|---|
| `workspace_write` (default) | `GUILD_WORKSPACE` (else the Guild checkout), plus `/tmp` and `{GUILD_HOME}/cache`. Relative paths resolve in the workspace. `run` cwd defaults to that workspace. | Refused (child is unsandboxed) |
| `full_access` | Any path the process can touch. `run` cwd defaults to `$HOME`. | Allowed |
| `read_only` | Refused | Refused |

This is a Guild gate around `executeTool`, not Codex `app-server` isolation and not a kernel sandbox. `spawn` inherits the same mode.

**Position markdown** may include `sandbox: read_only`, `sandbox: workspace_write`, or `sandbox: full_access`. That is the per-bot default when `GUILD_SANDBOX` is unset. Missing line = `workspace_write`. `GUILD_SANDBOX` still wins. Position files do **not** change OS permissions. There is no approval prompt.

Data lives under `GUILD_HOME` (default `~/.guild`): `guild.sqlite` (rooms, messages, trajectory; WAL), plus bots / library markdown, `models.json`, `oauth.json` (mode `0600`), optional `browser-profile/` (copied Chrome logins when real-profile browsing is on), and optional `commandcode.json` when Command Code is used. API keys may be env vars (`$OPENAI_API_KEY`, `$COMMAND_CODE_API_KEY`, …) or literals in `models.json`. Do not commit `~/.guild`.

**OpenCode Free** is the out-of-the-box keyless model path (`https://opencode.ai/zen/v1`). Prompts, system instructions, and turn histories leave your local machine and are processed by `opencode.ai` without requiring a local API key or account login. Privacy and retention are governed by OpenCode's terms. Switch providers or models in `/settings` if you require local-only inference (such as Ollama) or your own provider keys.

**Command Code** is an optional subscription picker (unofficial; Command Code's terms apply). Connect uses the official `cmd login` loopback (`127.0.0.1:5959+`) or a pasted `user_` key / `COMMAND_CODE_API_KEY`. Chat tries the Provider API first and falls back to `/alpha/generate` on `403 upgrade_required` (Pi's dual transport). Tools still run in Guild. The host picker hides `commandcode.json` and `~/.commandcode`.

### Restart, `/host`, and what the gates are not

**No hot reload.** There is no HMR. `guildd` loads daemon source and `src/public/*` once. Changing that code — including the `/host` denylist and MCP env redaction — does nothing until you stop the process (Ctrl-C / SIGTERM on the `guildd` listening on port 7420) and start it again. SQLite under `GUILD_HOME` survives a restart, including durable `live_turns` snapshots (orphaned turns are surfaced for explicit resume/dismiss rather than auto-re-executing). MCP stdio children and the browser CDP session do not survive a restart. `models.json` is re-read on request; an already-spawned MCP child keeps the env it started with.

**`/host/*` is an attach picker over `$HOME`, not a chroot.** The picker browses the machine on purpose so you can attach files from outside the workspace. A denylist refuses Guild secrets (`oauth.json`, `models.json`, `mcp.json`, `commandcode.json`, `browser-profile/` under `~/.guild` and `GUILD_HOME`), SSH private keys and `id_*` files, key-material suffixes (`.pem`, `.p12`, `.pfx`, `.key`, `.p8`, `.jks`, `.keystore`), and the usual credential files / folders (`~/.claude.json`, `~/.npmrc`, `~/.netrc`, `~/.yarnrc.yml`, `~/.git-credentials`, `~/.pgpass`, `~/.pypirc`, `~/.my.cnf`, `~/.env*`, `credentials.json`, `service-account.json`, `~/.aws`, `~/.docker`, `~/.gnupg`, `~/.claude`, `~/.codex`, `~/.commandcode`, `~/.cursor`, `~/.kube`, `~/.azure`, `~/.config/gcloud`, `~/.config/gh`, `~/Library/Keychains`). Non-secret `$HOME` and files such as `/etc/passwd` stay readable by design. A request with a foreign `Origin` is `403 cross-origin refused`. This list is **not** applied to the bot's `read` / `list` / `run` tools: under `full_access` those tools are you.

**MCP env and headers are masked on HTTP, not in the process.** `GET /mcp/servers`, `GET /mcp/host`, and the `POST` replies replace every `launch.env` and `launch.headers` value with `***` (keys stay, so the UI can show that env/headers are set). `{GUILD_HOME}/mcp.json` is mode `0600` and still holds the real values; spawned children and HTTP requests receive them. Anything that can read that file as your uid can read the keys.

**Cron is a local scheduler, not a second API.** `/cron` (list / create / pause / resume / run / remove) sits behind the same `sameOrigin` gate as every route — a foreign `Origin` gets `403 cross-origin refused`. `guildd` binds `127.0.0.1` by default (`GUILD_HOST`), so only local processes reach it. If you rebind to a LAN / Tailscale address, anything that can reach the port can create, edit, and run schedules, and each run wakes a seat with its prompt — the turn then runs that seat's tools as you. Keep the daemon on loopback unless you accept that blast radius.

**Network boundaries: loopback, Tailscale, and `/m` (no authentication).** `guildd` has **no user authentication** — there are no passwords, API tokens, or session logins on the web UI or `/m`. The `sameOrigin` check only guards against browser cross-origin requests by ensuring `Origin` matches local authorities (loopback `127.0.0.1`, RFC1918 private subnets, Tailscale CGNAT `100.64/10`, and MagicDNS `*.ts.net`). If `guildd` is bound to a LAN or Tailscale address (via `GUILD_HOST` or `--host`), anyone on that network who can reach port 7420 can open `/` or `/m`, read channels and attachments, post messages, steer active turns, and trigger tools executing as your user account. Keep `guildd` bound to `127.0.0.1` (the default) unless you deliberately accept that blast radius.

**`workspace_write` is a Guild tool gate, not a shell jail.** `gateTool` checks the `run` cwd and `write` / `read` / `list` paths against `GUILD_WORKSPACE` (else this checkout), plus `/tmp` and `{GUILD_HOME}/cache` (which also holds mode-`0600` redacted spill logs for truncated tool outputs under `cache/tool-output/` and MCP media blobs under `cache/mcp-media/`). MCP, `image_gen`, `browser`, `computer`, and `tts` are refused because they are unsandboxed. By default, the command body is still `execFile($SHELL, ["-lc", command])` as you — a `run` whose cwd is inside the workspace can `cat ~/.npmrc`, `curl`, or `rm` whatever your user can.

**Opt-in OS sandbox (`GUILD_OS_SANDBOX=1`).** Off by default. When enabled, `run` wraps the shell command with macOS Seatbelt (`/usr/bin/sandbox-exec`) or Linux bubblewrap (`bwrap`) when that binary is available, restricting writes to the workspace, `/tmp`, and `{GUILD_HOME}/cache` and denying access to `~/.ssh`, Guild secret files/`browser-profile`, and `.env*`. If the binary is unavailable, Guild **runs unsandboxed** and appends `[os-sandbox: unavailable — ran unsandboxed]` unless `GUILD_OS_SANDBOX_STRICT=1` is set (which refuses to run).

**Optional protocols & telemetry (opt-in / local-only).**
- **A2A v1.0 (`GUILD_A2A_ENABLED=1`)**: Disabled by default. Exposes `GET /.well-known/agent-card.json` and `POST /v1/message:send` behind the same `sameOrigin` guard with no built-in user authentication; terminate auth at a reverse proxy before remote exposure.
- **ACP (`guild acp`)**: Local stdio JSON-RPC 2.0 server sharing the daemon's `GuildStore` and local permissions.
- **OTel GenAI (`OTEL_EXPORTER_OTLP_ENDPOINT`)**: Strict no-op when unset. Sends OTLP HTTP/JSON spans (`gen_ai.*` metadata and token counts). Prompt and completion content are **omitted by default** unless `OTEL_GENAI_CAPTURE_CONTENT=1`.
- **SSE (`GET /rooms/:id/events`)**: Same-origin room event stream with 25s heartbeats and automatic polling fallback.

## What is not here

- Codex `app-server` isolation / `CODEX_HOME` per bot
- Full interactive UI for general tool-approval prompts (`src/approval.ts` provides the `deny > ask > mode > allow` evaluator/waiter; Position files do not yet auto-prompt every tool)
- Always-on OS-level jail (Seatbelt / bubblewrap is opt-in via `GUILD_OS_SANDBOX=1`; default `GUILD_SANDBOX` / Position `sandbox:` are a tool gate only)
- Multi-user auth, network allowlists, or an installer

Those are design, not code. See `docs/2026-08-23-guild-design.md`.

## How to use it anyway

- Run it on a machine you trust, with a model you trust.
- Do not paste secrets into a channel and then `@mention` a bot.
- Prefer a throwaway `GUILD_HOME` if you are evaluating.
- Assume a jailbroken / confused bot can `rm` or overwrite files you can overwrite.

## Reporting

The repo is public (`https://github.com/Jakevin/guild`). Prefer a private note to the maintainer. If you must use GitHub, open a **security** advisory (not a public issue) and include:

1. What the bot could do (path, command, not a full exploit PoC against third parties)
2. Whether it needs a model in the loop or is a direct HTTP/tool bug
3. Guild version / commit, OS, `GUILD_HOME` if relevant

Please do not file a public issue that includes a working exploit, credentials, or someone else's data.
