import { Service, type Context } from "cordis";
import { runMainTool, type MainToolResult } from "../main-bot.ts";
import type { GuildStore } from "../store.ts";
import { MASTER_TOOL_NAMES } from "../tools/types.ts";

export async function callMainTool(
  store: GuildStore,
  name: string,
  args: Record<string, unknown>,
  main: boolean | undefined,
): Promise<MainToolResult> {
  if (!main) return { text: "only the guild master can do that", isError: true };
  return runMainTool(store, name, args);
}

export class MainBotService extends Service {
  static inject = ["store", "tools"];

  constructor(ctx: Context) {
    super(ctx, "mainBot");
    for (const name of MASTER_TOOL_NAMES) {
      ctx.tools.register(name, (args, toolCtx) =>
        callMainTool(this.ctx.store.guild, name, args, toolCtx.main),
      );
    }
  }
}

export default MainBotService;
