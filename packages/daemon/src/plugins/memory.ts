import { Service, type Context } from "cordis";
import {
  formatTurnEvidence,
  harvestBotMemory,
  harvestChannelMemory,
  shouldHarvestMemory,
  shouldVerifyMemory,
  verifyTurn,
  type MemoryVerdict,
} from "../memory.ts";
import { isBareDmId } from "../store.ts";

export class MemoryService extends Service {
  static inject = ["store", "llm"];
  private readonly queues = new Map<string, Promise<void>>();

  constructor(ctx: Context) {
    super(ctx, "memory");
    ctx.on("guild/turn-complete", (turn) => {
      const store = ctx.store.guild;
      const env = ctx.store.env;
      const bot = store.getBot(turn.botId);
      const prefer = bot?.model ?? null;
      const wantBot =
        !isBareDmId(turn.roomId) &&
        shouldHarvestMemory(turn.userText, turn.reply);
      const room = store.getRoom(turn.roomId);
      const channelHandle = bot?.handle;
      const channelReply = `@${channelHandle || turn.botId}: ${turn.reply}`;
      const wantChannel =
        room?.kind === "channel" &&
        shouldHarvestMemory(turn.userText, channelReply);
      if (!wantBot && !wantChannel) return;

      let sharedVerdict: Promise<MemoryVerdict | null> | undefined;
      const getVerdict = (): Promise<MemoryVerdict | null> => {
        if (sharedVerdict) return sharedVerdict;
        if (!shouldVerifyMemory(turn.parts)) {
          sharedVerdict = Promise.resolve(null);
        } else {
          sharedVerdict = verifyTurn({
            dataDir: store.dataDir,
            env,
            userMessage: turn.userText,
            evidence: formatTurnEvidence(turn.parts),
          });
        }
        return sharedVerdict;
      };

      if (wantBot) {
        this.enqueue(`bot:${turn.botId}`, async () => {
          const verified = await getVerdict();
          await harvestBotMemory({
            store,
            botId: turn.botId,
            userMessage: turn.userText,
            reply: turn.reply,
            parts: turn.parts,
            env,
            prefer,
            verified,
          });
        });
      }
      if (wantChannel) {
        this.enqueue(`room:${turn.roomId}`, async () => {
          const verified = await getVerdict();
          await harvestChannelMemory({
            store,
            roomId: turn.roomId,
            userMessage: turn.userText,
            replies: [
              {
                handle: channelHandle,
                author: turn.botId,
                body: turn.reply,
              },
            ],
            parts: turn.parts,
            env,
            prefer,
            verified,
          });
        });
      }
    });
  }

  private enqueue(key: string, fn: () => Promise<void>): void {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev
      .then(fn)
      .catch(() => {})
      .finally(() => {
        if (this.queues.get(key) === next) {
          this.queues.delete(key);
        }
      });
    this.queues.set(key, next);
  }
}

export default MemoryService;
