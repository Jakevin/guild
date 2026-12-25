import { Type, type Tool } from "@earendil-works/pi-ai";
import { parseSandbox } from "../workspace.ts";
import {
  BUILTIN_TOOL_NAMES,
  MASTER_TOOL_NAMES,
  type SkillRef,
  type ToolContext,
  type ToolRoundPhase,
} from "./types.ts";

export const TRUNCATED_TOOL_FLAG = "__guild_truncated";

export function truncatedToolArgs(): Record<string, unknown> {
  return { [TRUNCATED_TOOL_FLAG]: true };
}

export function isTruncatedToolArgs(
  args: Record<string, unknown> | null | undefined,
): boolean {
  return Boolean(args && args[TRUNCATED_TOOL_FLAG] === true);
}

/** `outputTruncated` is Pi: fail every tool in a length-cut message. */
export function parseToolArgs(
  raw: string,
  outputTruncated = false,
): Record<string, unknown> {
  if (outputTruncated) return truncatedToolArgs();
  try {
    const args = JSON.parse(raw || "{}") as unknown;
    if (args && typeof args === "object" && !Array.isArray(args)) {
      return args as Record<string, unknown>;
    }
  } catch {
    /* invalid or cut-off JSON */
  }
  return truncatedToolArgs();
}

const COMPUTER_ACTIONS = [
  "windows",
  "ax",
  "see",
  "axset",
  "press",
  "op",
  "shot",
  "click",
  "type",
  "open",
  "cdp",
  "idle",
  "hud",
];

const BASE_TOOLS: Tool[] = [
  {
    name: "run",
    description:
      "Run a shell command on the user's local computer. Prefer workdir over cd. Check the [exit code: N] marker after every call; nonzero is a command failure, not a tool crash. Optionally provide a timeout in seconds (Pi bash: no default timeout). User Stop aborts. Do not tell the user to run the command themselves.",
    parameters: Type.Object({
      command: Type.String({ description: "Shell command" }),
      description: Type.Optional(
        Type.String({
          description:
            "One-line, 5–10 word summary of what this command does, for the UI only",
        }),
      ),
      workdir: Type.Optional(
        Type.String({
          description: "Working directory. Absolute, or ~. Defaults to the user's home.",
        }),
      ),
      timeout: Type.Optional(
        Type.Number({
          description: "Timeout in seconds (optional, no default timeout)",
        }),
      ),
    }),
  },
  {
    name: "read",
    description: "Read a UTF-8 text file from the user's computer.",
    parameters: Type.Object({
      path: Type.String({ description: "Absolute path, or ~ for home" }),
    }),
  },
  {
    name: "write",
    description: "Write a UTF-8 text file on the user's computer. Creates parent folders.",
    parameters: Type.Object({
      path: Type.String({ description: "Absolute path, or ~ for home" }),
      content: Type.String({ description: "File contents" }),
    }),
  },
  {
    name: "list",
    description: "List files in a directory on the user's computer.",
    parameters: Type.Object({
      path: Type.String({ description: "Directory path" }),
    }),
  },
  {
    name: "image_gen",
    description:
      "Generate an image from a text prompt (Grok Imagine / OpenAI Images). Use this instead of searching for an image_gen skill. Returns a local file and markdown the user can see in chat.",
    parameters: Type.Object({
      prompt: Type.String({
        description: "Image description. Be specific about subject, style, and composition.",
      }),
      aspect_ratio: Type.Optional(
        Type.String({
          description:
            "auto, 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3. Default auto.",
        }),
      ),
    }),
  },
  {
    name: "tts",
    description:
      "Speak text aloud (Microsoft Edge Read Aloud). Returns a local mp3 and markdown the user can play in chat. Use this for example sentences, reading practice, or any short spoken line. voice aliases: ja/nanami, keita, zh/zh-tw, zh-cn, en. Japanese kana picks Nanami; Hanzi picks zh-TW.",
    parameters: Type.Object({
      text: Type.String({
        description: "Text to speak. Max 2000 characters.",
      }),
      voice: Type.Optional(
        Type.String({
          description:
            "Voice id (ja-JP-NanamiNeural) or alias: ja, nanami, keita, zh, zh-cn, en. Default from the text.",
        }),
      ),
    }),
  },
  {
    name: "browser",
    description:
      "Drive a local Chromium-family browser via CDP. Default snapshots the user's active Chrome profile (Local State last_used; cookies/logins via sqlite backup) into ~/.guild/browser-profile/chrome and drives that copy — never the live profile. Set GUILD_BROWSER_REAL_PROFILE=0 for a throwaway profile (logged into nothing); off deletes the snapshot. Actions: open, snapshot, click, type, press, screenshot, close.",
    parameters: Type.Object({
      action: Type.String({
        description: "open | snapshot | click | type | press | screenshot | close",
      }),
      url: Type.Optional(Type.String({ description: "URL for action=open" })),
      ref: Type.Optional(
        Type.String({ description: "Snapshot ref like @e1 for click/type" }),
      ),
      text: Type.Optional(
        Type.String({ description: "Text to type, or key name for press" }),
      ),
    }),
  },
  {
    name: "computer",
    description:
      "Drive macOS GUI apps that are not a web browser. First use asks the human to allow; allow is remembered in GUILD_HOME. Chrome/Safari/Edge/Arc: use browser instead. Do not click pay, delete, publish, TCC, or bank UI. Actions: windows, shot, see (shot+folded AX), idle, open, op, ax, axset, press, hud, cdp. ax/see return look=L4 and a folded tree; search with query+look or expand with ref+look (no recapture). axset/press need that look and eN — stale eN fails. op needs window + x + y in window-local points; optional text types after click. Default writes post to the target pid without stealing focus; focus=true borrows the front app and flashes a HUD. Writes refuse if the window is on another Space or the user is at the keyboard.",
    parameters: Type.Object({
      action: Type.String({
        enum: COMPUTER_ACTIONS,
        description:
          "windows | shot | see | idle | open | op | ax | axset | press | hud | cdp",
      }),
      query: Type.Optional(
        Type.String({
          description:
            "Filter for windows, app name for open, or AX search when action=ax with look",
        }),
      ),
      look: Type.Optional(
        Type.String({ description: "Look id from ax/see (L4). Required for axset/press." }),
      ),
      window: Type.Optional(
        Type.String({ description: "Window id or owner substring" }),
      ),
      app: Type.Optional(Type.String({ description: "App name or .app path for open" })),
      op: Type.Optional(Type.String({ description: "AX action name for op" })),
      x: Type.Optional(Type.Number({ description: "Window-local x for op" })),
      y: Type.Optional(Type.Number({ description: "Window-local y for op" })),
      text: Type.Optional(
        Type.String({
          description: "axset value, text to type after op, or cdp insert. Ignored by press.",
        }),
      ),
      port: Type.Optional(
        Type.Number({ description: "CDP port for open --cdp or action=cdp" }),
      ),
      cdp: Type.Optional(
        Type.String({ description: "snapshot | click | type | shot when action=cdp" }),
      ),
      expr: Type.Optional(Type.String({ description: "JS expression for cdp" })),
      ref: Type.Optional(
        Type.String({ description: "AX eN or CDP snapshot ref like e1" }),
      ),
      focus: Type.Optional(
        Type.Boolean({
          description:
            "Borrow frontmost focus for op/click/type (flashes HUD). Default posts to pid.",
        }),
      ),
      ms: Type.Optional(Type.Number({ description: "HUD duration in ms" })),
    }),
  },
];

/** The guild master dispatches. It does not run a seat's tools. */
function masterTools(): Tool[] {
  return [
    {
      name: "create_bot",
      description:
        "Hire a guild seat. It joins #general. It does not become the guild master. Needs a name and a unique @handle.",
      parameters: Type.Object({
        name: Type.String({ description: "Display name" }),
        handle: Type.String({ description: "Handle without @" }),
        one_liner: Type.Optional(Type.String({ description: "One-line job" })),
      }),
    },
    {
      name: "create_channel",
      description: "Open a channel. The roster starts empty. Cannot be named general.",
      parameters: Type.Object({
        name: Type.String({ description: "Channel name without #" }),
      }),
    },
    {
      name: "assign",
      description:
        "Add existing seats to a channel and hand them the task. Handles must already exist. This starts their turn.",
      parameters: Type.Object({
        channel: Type.String({ description: "Channel name or id" }),
        handles: Type.String({
          description: "Seat handles, separated by spaces. Example: infra pm",
        }),
        task: Type.String({ description: "What those seats should do" }),
      }),
    },
    {
      name: "recall",
      description:
        "Read one guild-index id. Returns the task and the seat's one-line conclusion. Does not return tool logs or file contents.",
      parameters: Type.Object({
        id: Type.String({ description: "Index id such as a1" }),
      }),
    },
  ];
}

export function guildTools(
  skills: SkillRef[] = [],
  ctx: ToolContext = {},
): Tool[] {
  if (ctx.main) return masterTools();
  const names = skills.map((item) => item.name).filter(Boolean);
  const available = names.length ? ` Available: ${names.join(", ")}.` : "";
  const allowWrite = ctx.allowWrite !== false;
  const sandbox = parseSandbox(ctx.sandbox);
  let tools: Tool[] = allowWrite
    ? [...BASE_TOOLS]
    : BASE_TOOLS.filter((tool) => tool.name !== "write");
  if (sandbox === "read_only") {
    tools = tools.filter(
      (tool) => tool.name === "read" || tool.name === "list",
    );
  } else if (sandbox === "workspace_write") {
    tools = tools.filter(
      (tool) =>
        tool.name !== "image_gen" &&
        tool.name !== "tts" &&
        tool.name !== "browser" &&
        tool.name !== "computer",
    );
  }
  if (process.platform !== "darwin") {
    tools = tools.filter((tool) => tool.name !== "computer");
  }
  if (!ctx.cronRun) {
    tools.push({
      name: "cronjob",
      description:
        "Schedule a later turn. scope=channel is a 委託 job (bot must be on that hall); scope=bot is independent and never posts to chat. delivery=hall mixes into the hall; delivery=sheet keeps replies on the schedule page. Actions: create, list, pause, resume, run, remove, update. schedule is the time phrase; prompt is the work. bot_id defaults to this seat. Do not create cron jobs from a cron run.",
      parameters: Type.Object({
        action: Type.String({
          description: "create | list | pause | resume | run | remove | update",
        }),
        schedule: Type.Optional(
          Type.String({
            description:
              "Natural language or Hermes form: 每10分鐘, in 30m, every 2h, 每天9點, 0 9 * * *, ISO",
          }),
        ),
        prompt: Type.Optional(
          Type.String({ description: "Self-contained task for the seat" }),
        ),
        name: Type.Optional(Type.String({ description: "Short job name" })),
        job_id: Type.Optional(Type.String({ description: "Job id or name" })),
        bot_id: Type.Optional(Type.String({ description: "Seat to run" })),
        room_id: Type.Optional(
          Type.String({ description: "Hall id for a 委託 job. Defaults to this hall." }),
        ),
        scope: Type.Optional(
          Type.String({ description: "channel (委託) or bot (independent)" }),
        ),
        delivery: Type.Optional(
          Type.String({
            description: "hall (mix into chat) or sheet (only the schedule page)",
          }),
        ),
      }),
    });
  }
  tools.push({
    name: "skill",
    description: `Load a staffed skill's full instructions by name.${available}`,
    parameters: Type.Object({
      name: Type.String({ description: "Skill name or slug" }),
    }),
  });
  if ((ctx.spawnDepth ?? 0) < 1) {
    const agents = ctx.subagents ?? [];
    const listed = agents
      .slice(0, 40)
      .map((item) => {
        const hint = item.description ? ` — ${item.description}` : "";
        return `${item.name}${hint}`;
      })
      .join("; ");
    const catalog = listed ? ` Available: ${listed}.` : "";
    tools.push({
      name: "spawn",
      description: `Delegate to a specialist (Devin run_subagent / Pi subagent / Codex spawn_agent). Fresh context; returns a summary, not a transcript. You stay coordinator. Single: title + task + profile (aliases: description/prompt, name/agent). Profiles: explorer (read-only survey), reviewer (read-only critique), worker (bounded patch). luna-explore maps to explorer, luna-general to worker. Independent surveys: background=true (is_background), then read_spawn with the agent_id before the final reply. Parallel: several spawn calls this round, or tasks: [{title, task, profile}, ...] (max 8, 4 at a time). Do not spawn for one known file or a one-line change.${catalog} A read_only parent still spawns; the child stays read_only. Subagents cannot spawn children.`,
      parameters: Type.Object({
        prompt: Type.Optional(
          Type.String({
            description: "Self-contained task. Same as task.",
          }),
        ),
        task: Type.Optional(
          Type.String({ description: "Alias of prompt (Devin/Pi)" }),
        ),
        name: Type.Optional(
          Type.String({
            description: "Subagent name or slug. Default worker.",
          }),
        ),
        agent: Type.Optional(
          Type.String({ description: "Alias of name (Pi)" }),
        ),
        profile: Type.Optional(
          Type.String({
            description:
              "Devin profile: explorer | reviewer | worker. luna-explore → explorer, luna-general → worker.",
          }),
        ),
        description: Type.Optional(
          Type.String({
            description: "Short 3–8 word label for the chat UI",
          }),
        ),
        title: Type.Optional(
          Type.String({ description: "Alias of description (Devin title)" }),
        ),
        background: Type.Optional(
          Type.Boolean({
            description:
              "If true, return agent_id immediately and keep working. Then call read_spawn.",
          }),
        ),
        is_background: Type.Optional(
          Type.Boolean({ description: "Alias of background (Devin)" }),
        ),
        isolate: Type.Optional(
          Type.String({
            enum: ["worktree"],
            description:
              'Optional "worktree" to isolate the subagent in a git worktree (falls back with a warning if workspace is not a git repo).',
          }),
        ),
        tasks: Type.Optional(
          Type.Array(
            Type.Object({
              prompt: Type.Optional(Type.String()),
              task: Type.Optional(Type.String()),
              name: Type.Optional(Type.String()),
              agent: Type.Optional(Type.String()),
              profile: Type.Optional(Type.String()),
              description: Type.Optional(Type.String()),
              title: Type.Optional(Type.String()),
              isolate: Type.Optional(Type.String({ enum: ["worktree"] })),
            }),
            {
              description:
                "Pi parallel: run these subagents concurrently (max 8, 4 at a time).",
            },
          ),
        ),
      }),
    });
    tools.push({
      name: "read_spawn",
      description:
        "Read a background spawn started with background=true (Devin read_subagent). Pass agent_id from spawn. block=true (default) waits; block=false returns running or the summary.",
      parameters: Type.Object({
        agent_id: Type.Optional(
          Type.String({ description: "Id returned by background spawn" }),
        ),
        id: Type.Optional(Type.String({ description: "Alias of agent_id" })),
        block: Type.Optional(
          Type.Boolean({
            description: "Wait for the child. Default true.",
          }),
        ),
      }),
    });
  }
  for (const mcp of sandbox === "full_access" ? ctx.mcpTools ?? [] : []) {
    tools.push({
      name: mcp.callName,
      description: mcp.description,
      parameters: Type.Object({}, { additionalProperties: true }),
    });
  }
  return tools;
}

export const GUILD_TOOLS: Tool[] = guildTools();

/** Single-source OpenAI JSON Schema projection from TypeBox definitions. */
function toOpenAiParameters(schema: unknown): {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
} {
  const plain = JSON.parse(JSON.stringify(schema || {})) as {
    properties?: Record<string, unknown>;
    required?: unknown;
  };
  return {
    type: "object",
    properties: plain.properties ?? {},
    required: Array.isArray(plain.required)
      ? plain.required.filter((item): item is string => typeof item === "string")
      : [],
  };
}

export function openaiTools(skills: SkillRef[] = [], ctx: ToolContext = {}) {
  return guildTools(skills, ctx).map((tool) => {
    const mcp = (ctx.mcpTools ?? []).find((item) => item.callName === tool.name);
    return {
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: mcp
          ? mcp.inputSchema
          : toOpenAiParameters(tool.parameters),
      },
    };
  });
}

export const OPENAI_TOOLS = openaiTools();

function alnumKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Levenshtein edit distance — only used on unknown tool names. */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const keep = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1]
          ? prev
          : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = keep;
    }
  }
  return dp[n];
}

export function suggestToolName(name: string, known: string[]): string | null {
  const raw = String(name || "").trim();
  const key = alnumKey(raw);
  if (!key) return null;
  const unique = [...new Set(known.filter(Boolean))];
  const exact = unique.find((item) => item !== raw && alnumKey(item) === key);
  if (exact) return exact;
  const maxD = key.length <= 4 ? 1 : 2;
  const fuzzy = unique.filter((item) => {
    if (item === raw) return false;
    return editDistance(key, alnumKey(item)) <= maxD;
  });
  return fuzzy.length === 1 ? fuzzy[0] : null;
}

export function knownToolNames(ctx: ToolContext = {}): string[] {
  if (ctx.main) return [...MASTER_TOOL_NAMES];
  const names: string[] = [...BUILTIN_TOOL_NAMES];
  for (const tool of ctx.mcpTools ?? []) {
    if (tool.callName) names.push(tool.callName);
  }
  return names;
}

export function unknownToolMessage(name: string, known: string[] = []): string {
  const hint = suggestToolName(name, known);
  return hint
    ? `unknown tool: ${name}. Did you mean '${hint}'? Tool names must match exactly.`
    : `unknown tool: ${name}`;
}

/**
 * Codex interactive has no tool-round budget: a turn samples until the model
 * emits an assistant message (context is managed by compact, not a round cap).
 * This number is only a runaway fuse so a stuck tool loop cannot hang guildd.
 */
export const MAX_TOOL_ROUNDS = 128;
/** Spawn child loop cap (includes the wrap round). */
export const SPAWN_TOOL_ROUNDS = 48;

export const EMPTY_AFTER_TOOLS = "（工具跑完了，但模型沒寫最終回覆）";

export const TOOL_LOOP_WRAP =
  "You've reached the maximum number of tool-calling iterations allowed. Please provide a final response summarizing what you've found and accomplished so far, without calling any more tools.";

export const TOOL_LOOP_STALL =
  "Stop calling tools now and write the user a final reply with what you already have. If you cannot finish, say what is still missing.";

export const TOOL_LOOP_EXHAUSTED =
  "這輪工具還在繼續，先停在這裡以免卡住。再送一次即可接著做。";

export function nextToolRound(
  round: number,
  spawnDepth = 0,
): ToolRoundPhase {
  const cap = spawnDepth >= 1 ? SPAWN_TOOL_ROUNDS : MAX_TOOL_ROUNDS;
  if (round >= cap) return "stop";
  if (round === cap - 1) return "wrap";
  return "continue";
}

export const TOOL_SYSTEM = `You ARE already running on the user's local computer (Guild, same design as Pi / DeepSeek Harness).
Tools: run, read, write, list, skill, spawn, image_gen, tts, browser, computer, cronjob, plus any connected MCP tools (names start with mcp__).
You can inspect RAM, disk, CPU, processes, files, and run shell commands.
Never say you cannot access this machine. Never tell the user to run the command themselves.
When the question is about this computer, call tools first, then answer with evidence from the output.
To generate an image, call image_gen with a prompt. Do not search the disk or load skills looking for Imagine. After it returns, include the markdown image in your reply.
To speak text aloud (example sentences, 聽力, a short line), call tts with text and an optional voice (ja/nanami, keita, zh, zh-cn, en). After it returns, include the markdown audio link in your reply.
To use a real website in a browser, call browser with action=open and a url, then snapshot/click/type using refs like @e1. Default is a Hermes-shaped snapshot of the user's last_used Chrome profile (never the live profile). Set GUILD_BROWSER_REAL_PROFILE=0 for a throwaway empty profile.
To drive a macOS GUI app that is not a browser, call computer (windows / shot / see / idle / open / op / ax / axset / press). First use asks the human to allow; once allowed it is remembered. Default op posts to the app pid without stealing focus; set focus=true only if that does nothing (HUD flashes). ax/see return look=L4 and a folded AX tree — search with query+look, expand with ref+look. axset/press need that look and eN; stale refs fail. Do not op Chrome/Safari/Edge/Arc — those stay on browser. Do not click pay, delete, publish, TCC, or bank UI.
You stay coordinator. Spawn is the specialist, not a last resort (Devin run_subagent / Pi subagent / Codex spawn_agent). Call spawn for a survey (explorer / luna-explore), a critique (reviewer), or a bounded patch (worker / luna-general) instead of stuffing that work into this turn with list/read/run. Do not spawn for one known file or a one-line change. Independent surveys: spawn with background=true, keep working, then read_spawn {agent_id, block:true} before the final reply. Or several spawn calls / tasks: [{title, task, profile}] this round. Task must be self-contained (child has a fresh context). Do not let a child commit, push, or decide architecture. A read_only seat can still spawn; the child stays read_only. Subagents cannot spawn children.
Independent tool calls in one round also run in parallel — fire several reads/searches together.
Check the [exit code: N] marker on every run result; investigate failures before moving on. Prefer the workdir argument over cd.
To follow a staffed skill, call skill with its exact name (or slug) before applying it. Relative paths in a skill resolve against that skill's base directory.
When the user asks to 排程 / schedule a later hall turn — including natural-language times like 每10分鐘, 10分鐘後, tomorrow 9am — call cronjob create. schedule is the time phrase; prompt is the self-contained task (the job will not see this live turn). bot_id defaults to you. Also accepts in 30m, every 2h, 0 9 * * *, ISO. To change name, prompt, or time, call cronjob update. A cron run cannot create more cron jobs.
Prefer small commands. macOS RAM: sysctl hw.memsize ; memory_pressure. Disk: df -h.`;
