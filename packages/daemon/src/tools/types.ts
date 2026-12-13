import type { McpToolRef } from "../mcp.ts";
export { MASTER_TOOL_NAMES } from "../workspace.ts";
import type { Sandbox } from "../workspace.ts";

export const BUILTIN_TOOL_NAMES = [
  "run",
  "read",
  "write",
  "list",
  "skill",
  "spawn",
  "read_spawn",
  "image_gen",
  "tts",
  "browser",
  "computer",
  "cronjob",
] as const;

export type SkillRef = {
  name: string;
  slug?: string;
  body: string;
  description?: string;
  path?: string;
};

export type SubAgentRef = {
  name: string;
  slug: string;
  description?: string;
  instructions: string;
  readOnly: boolean;
  path?: string;
  source?: "catalog" | "user" | "host";
};

export type ToolTrace = {
  name: string;
  args: Record<string, unknown>;
  text: string;
  isError: boolean;
  running?: boolean;
};

export type ToolProgress = {
  thinking: string;
  traces: ToolTrace[];
  /** Visible recap so far (text that arrived with tool calls). */
  draft?: string;
};

export type ToolOutcome = { text: string; isError: boolean };

export type SpawnHandle = {
  id: string;
  title: string;
  profile: string;
  done: Promise<ToolOutcome>;
  outcome?: ToolOutcome;
  abort?: AbortController;
};

export type ToolDispatch = (
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<ToolOutcome>;

export type ToolContext = {
  skills?: SkillRef[];
  subagents?: SubAgentRef[];
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Grok depth-1: children cannot spawn. */
  spawnDepth?: number;
  allowWrite?: boolean;
  onProgress?: (update: ToolProgress) => void;
  /** Drain user steers injected mid-turn (Codex-style). */
  pullSteers?: () => string[];
  signal?: AbortSignal;
  mcpTools?: McpToolRef[];
  /** Codex-shaped. Default workspace_write. */
  sandbox?: Sandbox;
  /** Root for workspace_write. Relative tool paths resolve here. */
  workspace?: string;
  /** DSH-style: live daemon routes through ctx.tools.execute. */
  dispatch?: ToolDispatch;
  /** Devin-style background spawn handles for this turn. Same Map across dispatch clones. */
  spawnHandles?: Map<string, SpawnHandle>;
  /** Channel or DM this turn is in. Cron jobs default here. */
  roomId?: string;
  /** Recent user texts for a stop-hook nudge. Not tool results. */
  userAsks?: string[];
  /** Inner imitation call must not ask Jev again. */
  skipJevNudge?: boolean;
  /** Seat running this turn. cronjob create defaults here. */
  botId?: string;
  /** This turn is the guild master. Unlocks create_bot, create_channel, assign. */
  main?: boolean;
  /** Hermes: cron child sessions cannot manage cron. */
  cronRun?: boolean;
  /** Pause the live row until the user allows computer use. */
  askComputer?: () => Promise<boolean>;
  /** Live tool traces for this turn. Survives a later model-round throw. */
  traces?: ToolTrace[];
};

export type ToolRoundPhase = "continue" | "wrap" | "stop";
