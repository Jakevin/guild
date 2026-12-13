import { jevNudgeContinue, NUDGE_REASON, type NudgeMark } from "./jev-nudge.ts";
import {
  EMPTY_AFTER_TOOLS,
  nextToolRound,
  TOOL_LOOP_EXHAUSTED,
  TOOL_LOOP_STALL,
  TOOL_LOOP_WRAP,
} from "./tools/definitions.ts";
import {
  abortBackgroundSpawns,
  emitProgress,
  executeToolTraced,
  takeSteers,
  throwIfAborted,
} from "./tools/executors.ts";
import type { ToolContext, ToolOutcome, ToolTrace } from "./tools/types.ts";
import { stalledToolLoop } from "./turn-policy.ts";

export * from "./workspace.ts";

export type LoopCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type LoopAsk = {
  calls: LoopCall[];
  text: string;
  thinking?: string;
};

/** One model recap and/or the tool round that followed it. */
export type LoopBeat = {
  text?: string;
  traces?: ToolTrace[];
};

export type AgentLoopResult = {
  text: string;
  traces: ToolTrace[];
  thinking: string;
  beats: LoopBeat[];
};

/**
 * Shared tool loop (DSH-style). Providers only implement `ask`.
 * Tool execution always goes through executeToolTraced → ctx.tools when dispatched.
 */
export async function runAgentLoop(input: {
  toolCtx: ToolContext;
  traces?: ToolTrace[];
  thinkingChunks?: string[];
  ask: (state: {
    round: number;
    wrap: boolean;
    wrapPrompt: string | null;
    steer: string | null;
  }) => Promise<LoopAsk | null>;
  onRetry?: (lateSteer: string) => void;
  onTools?: (calls: LoopCall[], outcomes: ToolOutcome[]) => void;
  /** Test double. Production asks Jev through the Command Code key. */
  nudge?: (input: {
    text: string;
    toolNames: string[];
    marks: NudgeMark[];
  }) => Promise<{ note: string } | null>;
  exhausted?: string;
  emptyAfterTools?: string;
  nullIfNoTraces?: boolean;
}): Promise<AgentLoopResult | null> {
  const traces = input.traces ?? [];
  input.toolCtx.traces = traces;
  const thinkingChunks = input.thinkingChunks ?? [];
  const exhausted = input.exhausted ?? TOOL_LOOP_EXHAUSTED;
  const emptyAfterTools = input.emptyAfterTools ?? EMPTY_AFTER_TOOLS;
  const thinkingOf = () => thinkingChunks.join("\n\n");
  const beats: LoopBeat[] = [];
  const draftOf = () =>
    beats
      .map((beat) => beat.text?.trim())
      .filter(Boolean)
      .join("\n\n");
  const rounds: ToolTrace[][] = [];
  const nudgeMarks: NudgeMark[] = [];
  let toolsAtNudge = 0;
  const progress = () =>
    emitProgress(input.toolCtx, traces, thinkingOf(), draftOf());
  const pushText = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    const last = beats[beats.length - 1];
    if (last?.text && !last.traces) {
      last.text = `${last.text}\n\n${text}`;
    } else {
      beats.push({ text });
    }
    progress();
  };
  const finish = (fallback: string, abortKids = false): AgentLoopResult => {
    if (abortKids) abortBackgroundSpawns(input.toolCtx);
    const text = draftOf() || fallback;
    return { text, traces, thinking: thinkingOf(), beats };
  };

  try {
    for (let round = 0; ; round++) {
      throwIfAborted(input.toolCtx);
      const native = nextToolRound(round, input.toolCtx.spawnDepth ?? 0);
      const stalled =
        native === "continue" && stalledToolLoop(rounds);
      const phase = native === "stop" ? "stop" : stalled ? "wrap" : native;
      if (phase === "stop") {
        if (!traces.length && input.nullIfNoTraces) return null;
        return finish(exhausted, true);
      }
      progress();
      const wrapPrompt =
        phase === "wrap"
          ? stalled
            ? TOOL_LOOP_STALL
            : TOOL_LOOP_WRAP
          : null;
      const asked = await input.ask({
        round,
        wrap: phase === "wrap",
        wrapPrompt,
        steer: takeSteers(input.toolCtx),
      });
      if (!asked) {
        if (!traces.length && input.nullIfNoTraces) return null;
        return finish(traces.length ? exhausted : emptyAfterTools, true);
      }
      if (asked.thinking?.trim()) {
        thinkingChunks.push(asked.thinking.trim());
        progress();
      }
      const thinking = thinkingOf();
      if (phase === "wrap") {
        pushText(asked.text);
        takeSteers(input.toolCtx);
        return finish(emptyAfterTools, true);
      }
      if (!asked.calls.length) {
        const late = takeSteers(input.toolCtx);
        if (late) {
          input.onRetry?.(late);
          continue;
        }
        pushText(asked.text);
        if (draftOf() && input.onRetry && !input.toolCtx.skipJevNudge) {
          if (nudgeMarks.length) {
            nudgeMarks[nudgeMarks.length - 1]!.toolsAfter = traces.length - toolsAtNudge;
          }
          const judge = input.nudge ?? ((snap) => jevNudgeContinue({
            ctx: input.toolCtx,
            assistantText: snap.text,
            toolNames: snap.toolNames,
            marks: snap.marks,
          }));
          const continued = await judge({
            text: asked.text,
            toolNames: traces.map((row) => row.name).filter((name) => name !== "jev"),
            marks: nudgeMarks,
          }).catch(() => null);
          if (continued) {
            traces.push({
              name: "jev",
              args: {},
              text: continued.note,
              isError: false,
            });
            progress();
            nudgeMarks.push({ text: asked.text, toolsAfter: 0 });
            toolsAtNudge = traces.length;
            input.onRetry(NUDGE_REASON);
            continue;
          }
        }
        if (draftOf()) return finish("");
        if (traces.length) return finish(emptyAfterTools, true);
        if (input.nullIfNoTraces) return null;
        return finish(emptyAfterTools);
      }
      pushText(asked.text);
      const before = traces.length;
      const outcomes = await Promise.all(
        asked.calls.map((call) =>
          executeToolTraced(
            call.name,
            call.args,
            input.toolCtx,
            traces,
            thinking,
          ),
        ),
      );
      const batch = traces.slice(before);
      rounds.push(batch);
      beats.push({ traces: batch });
      progress();
      input.onTools?.(asked.calls, outcomes);
    }
  } catch (error) {
    abortBackgroundSpawns(input.toolCtx);
    throw error;
  }
}
