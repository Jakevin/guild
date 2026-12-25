import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ToolTrace } from "./tools.ts";
import { stalledToolLoop } from "./turn-policy.ts";

export type EvalThresholds = {
  maxErrorRate?: number;
  maxTokens?: number;
  failOnStall?: boolean;
  /** Blended USD per 1M tokens when trajectory events lack explicit `costUsd`. */
  costPerMillionTokens?: number;
};

export type EvalTrajectoryRow = {
  seq?: number;
  ts?: string;
  turnId?: string;
  botId?: string;
  kind?: string;
  summary?: string;
  payload?: unknown;
  result?: string;
  durationMs?: number;
  isError?: boolean;
  live?: boolean;
  usage?: {
    input?: number;
    output?: number;
    totalTokens?: number;
    costUsd?: number;
  };
};

export type TrajectoryEvalResult = {
  file: string;
  turns: number;
  toolCalls: number;
  toolErrors: number;
  errorRate: number;
  stallDetected: boolean;
  totalTokens: number;
  estimatedCostUsd: number;
  pass: boolean;
  reasons: string[];
};

export type EvalReport = {
  results: TrajectoryEvalResult[];
  summary: {
    files: number;
    passed: number;
    failed: number;
    turns: number;
    toolCalls: number;
    toolErrors: number;
    errorRate: number;
    stalls: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  pass: boolean;
};

const DEFAULT_COST_PER_MILLION_TOKENS = 3;
const CHARS_PER_TOKEN = 4;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function extractUsage(row: EvalTrajectoryRow): { tokens?: number; costUsd?: number } {
  const payload = asRecord(row.payload);
  const usage = row.usage ?? asRecord(payload?.usage);
  if (!usage) return {};
  const explicitTotal = finiteNumber(usage.totalTokens);
  const input = finiteNumber(usage.input) ?? 0;
  const output = finiteNumber(usage.output) ?? 0;
  const tokens =
    explicitTotal !== undefined
      ? explicitTotal
      : input > 0 || output > 0
        ? input + output
        : undefined;
  const costUsd = finiteNumber(usage.costUsd);
  return { tokens, costUsd };
}

function estimateEventTokens(row: EvalTrajectoryRow): number {
  let chars = 0;
  if (typeof row.summary === "string") chars += row.summary.length;
  if (typeof row.result === "string") chars += row.result.length;
  if (row.payload !== undefined) {
    if (typeof row.payload === "string") {
      chars += row.payload.length;
    } else {
      try {
        chars += JSON.stringify(row.payload).length;
      } catch {
        /* ignore */
      }
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function toToolTrace(row: EvalTrajectoryRow): ToolTrace {
  const payload = asRecord(row.payload);
  const name =
    typeof payload?.name === "string" && payload.name.trim()
      ? payload.name.trim()
      : row.kind === "spawn"
        ? "spawn"
        : String(row.summary || "tool").split(/\s+/)[0] || "tool";
  const args = asRecord(payload?.args) ?? {};
  return {
    name,
    args,
    text: typeof row.result === "string" ? row.result : "",
    isError: Boolean(row.isError),
  };
}

export function loadTrajectoryFile(filePath: string): EvalTrajectoryRow[] {
  const raw = readFileSync(filePath, "utf8");
  const rows: EvalTrajectoryRow[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      rows.push(parsed as EvalTrajectoryRow);
    }
  }
  return rows;
}

export function discoverTrajectoryFiles(targetPath: string): string[] {
  const full = resolve(targetPath);
  const stat = statSync(full);
  if (!stat.isDirectory()) return [full];
  const found: string[] = [];
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const child = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(child);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        found.push(child);
      }
    }
  };
  walk(full);
  return found;
}

export function scoreTrajectory(
  file: string,
  rawEvents: EvalTrajectoryRow[],
  thresholds: EvalThresholds = {},
): TrajectoryEvalResult {
  const events = rawEvents.filter((row) => !row.live);
  const turnIds = new Set<string>();
  const allTurnIds = new Set<string>();
  let toolCalls = 0;
  let toolErrors = 0;
  let explicitTokens = 0;
  let estimatedTokens = 0;
  let explicitCostUsd = 0;
  let sawExplicitCost = false;

  const toolRounds: ToolTrace[][] = [];

  for (const event of events) {
    const tid = typeof event.turnId === "string" ? event.turnId : "";
    if (tid) {
      allTurnIds.add(tid);
      if (event.kind === "user" || event.kind === "assistant") {
        turnIds.add(tid);
      }
    }
    const usage = extractUsage(event);
    if (usage.tokens !== undefined) {
      explicitTokens += usage.tokens;
    } else {
      estimatedTokens += estimateEventTokens(event);
    }
    if (usage.costUsd !== undefined) {
      sawExplicitCost = true;
      explicitCostUsd += usage.costUsd;
    }
    if (event.kind === "tool" || event.kind === "spawn") {
      toolCalls += 1;
      if (event.isError) toolErrors += 1;
      const trace = toToolTrace(event);
      // Treat each tool event sequentially as a round so repeated/erroring calls
      // in a saved trajectory reliably trigger stalledToolLoop detection.
      toolRounds.push([trace]);
    }
  }

  const turns = turnIds.size || allTurnIds.size;
  const errorRate = toolCalls > 0 ? Number((toolErrors / toolCalls).toFixed(4)) : 0;
  const stallDetected = stalledToolLoop(toolRounds);
  const totalTokens = explicitTokens > 0 ? explicitTokens + estimatedTokens : estimatedTokens;
  const rate = thresholds.costPerMillionTokens ?? DEFAULT_COST_PER_MILLION_TOKENS;
  const estimatedCostUsd = Number(
    (
      sawExplicitCost
        ? explicitCostUsd
        : (totalTokens / 1_000_000) * rate
    ).toFixed(6),
  );

  const reasons: string[] = [];
  if (thresholds.maxErrorRate !== undefined && errorRate > thresholds.maxErrorRate) {
    reasons.push(`errorRate ${errorRate} > maxErrorRate ${thresholds.maxErrorRate}`);
  }
  if (thresholds.maxTokens !== undefined && totalTokens > thresholds.maxTokens) {
    reasons.push(`totalTokens ${totalTokens} > maxTokens ${thresholds.maxTokens}`);
  }
  if (thresholds.failOnStall && stallDetected) {
    reasons.push("stallDetected");
  }

  return {
    file,
    turns,
    toolCalls,
    toolErrors,
    errorRate,
    stallDetected,
    totalTokens,
    estimatedCostUsd,
    pass: reasons.length === 0,
    reasons,
  };
}

export function runEval(
  targetPath: string,
  thresholds: EvalThresholds = {},
): EvalReport {
  const files = discoverTrajectoryFiles(targetPath);
  const results = files.map((file) =>
    scoreTrajectory(file, loadTrajectoryFile(file), thresholds),
  );
  const turns = results.reduce((sum, row) => sum + row.turns, 0);
  const toolCalls = results.reduce((sum, row) => sum + row.toolCalls, 0);
  const toolErrors = results.reduce((sum, row) => sum + row.toolErrors, 0);
  const stalls = results.reduce((sum, row) => sum + (row.stallDetected ? 1 : 0), 0);
  const totalTokens = results.reduce((sum, row) => sum + row.totalTokens, 0);
  const estimatedCostUsd = Number(
    results.reduce((sum, row) => sum + row.estimatedCostUsd, 0).toFixed(6),
  );
  const passed = results.filter((row) => row.pass).length;
  const failed = results.length - passed;
  return {
    results,
    summary: {
      files: results.length,
      passed,
      failed,
      turns,
      toolCalls,
      toolErrors,
      errorRate: toolCalls > 0 ? Number((toolErrors / toolCalls).toFixed(4)) : 0,
      stalls,
      totalTokens,
      estimatedCostUsd,
    },
    pass: failed === 0,
  };
}

export function formatEvalJson(report: EvalReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function formatEvalTable(report: EvalReport): string {
  const header = "STATUS  TURNS  TOOLS  ERR%   STALL  TOKENS   COST($)   FILE";
  const lines = [header];
  for (const row of report.results) {
    const status = row.pass ? "PASS  " : "FAIL  ";
    const errPct = `${(row.errorRate * 100).toFixed(1)}%`.padEnd(5);
    const stall = row.stallDetected ? "yes  " : "no   ";
    lines.push(
      `${status}  ${String(row.turns).padStart(5)}  ${String(row.toolCalls).padStart(5)}  ${errPct}  ${stall}  ${String(row.totalTokens).padStart(6)}  ${row.estimatedCostUsd.toFixed(6).padStart(8)}  ${row.file}`,
    );
    if (row.reasons.length) {
      lines.push(`        reason: ${row.reasons.join("; ")}`);
    }
  }
  const s = report.summary;
  lines.push(
    `TOTAL   files=${s.files} pass=${s.passed} fail=${s.failed} turns=${s.turns} tools=${s.toolCalls} errs=${s.toolErrors} stalls=${s.stalls} tokens=${s.totalTokens} cost=$${s.estimatedCostUsd.toFixed(6)}`,
  );
  return `${lines.join("\n")}\n`;
}

export function runEvalCli(
  opts: {
    targetPath: string;
    json?: boolean;
    thresholds?: EvalThresholds;
  },
  stdout: Pick<NodeJS.WritableStream, "write"> = process.stdout,
  stderr: Pick<NodeJS.WritableStream, "write"> = process.stderr,
): number {
  try {
    const report = runEval(opts.targetPath, opts.thresholds);
    if (report.results.length === 0) {
      stderr.write(`no trajectory .jsonl files found at ${opts.targetPath}\n`);
      return 1;
    }
    stdout.write(opts.json ? formatEvalJson(report) : formatEvalTable(report));
    return report.pass ? 0 : 1;
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
