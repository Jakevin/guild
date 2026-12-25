import type { ChatUsage } from "@guild/protocol";

export function blankUsage(): ChatUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    costUsd: 0,
    rounds: 0,
    durationMs: 0,
  };
}

export function addUsage(acc: ChatUsage, next?: ChatUsage | null): ChatUsage {
  if (!next) return acc;
  acc.input = (acc.input ?? 0) + (next.input ?? 0);
  acc.output = (acc.output ?? 0) + (next.output ?? 0);
  acc.cacheRead = (acc.cacheRead ?? 0) + (next.cacheRead ?? 0);
  acc.cacheWrite = (acc.cacheWrite ?? 0) + (next.cacheWrite ?? 0);
  acc.reasoning = (acc.reasoning ?? 0) + (next.reasoning ?? 0);
  acc.totalTokens = (acc.totalTokens ?? 0) + (next.totalTokens ?? 0);
  acc.costUsd = (acc.costUsd ?? 0) + (next.costUsd ?? 0);
  acc.rounds = (acc.rounds ?? 0) + (next.rounds ?? 0);
  if (next.provider) acc.provider = next.provider;
  if (next.model) acc.model = next.model;
  return acc;
}

export function fromPiUsage(usage?: {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  totalTokens?: number;
  cost?: { total?: number };
} | null): ChatUsage {
  if (!usage) return { rounds: 1 };
  const input = num(usage.input);
  const output = num(usage.output);
  const total =
    num(usage.totalTokens) || (input || 0) + (output || 0) || undefined;
  return {
    input,
    output,
    cacheRead: num(usage.cacheRead),
    cacheWrite: num(usage.cacheWrite),
    reasoning: num(usage.reasoning),
    totalTokens: total,
    costUsd: num(usage.cost?.total),
    rounds: 1,
  };
}

export function fromOpenAiUsage(usage?: {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  input_tokens_details?: { cached_tokens?: number };
} | null): ChatUsage {
  if (!usage) return { rounds: 1 };
  const input = num(usage.prompt_tokens);
  const output = num(usage.completion_tokens);
  const cacheRead =
    num(usage.prompt_tokens_details?.cached_tokens) ??
    num(usage.input_tokens_details?.cached_tokens);
  return {
    input,
    output,
    cacheRead,
    totalTokens: num(usage.total_tokens) || sum(input, output),
    rounds: 1,
  };
}

export function fromAnthropicUsage(usage?: {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
} | null): ChatUsage {
  if (!usage) return { rounds: 1 };
  const input = num(usage.input_tokens);
  const output = num(usage.output_tokens);
  return {
    input,
    output,
    cacheRead: num(usage.cache_read_input_tokens),
    cacheWrite: num(usage.cache_creation_input_tokens),
    totalTokens: sum(input, output),
    rounds: 1,
  };
}

/**
 * Total prompt tokens for providers whose `input` excludes cache tokens
 * (Anthropic, Pi). Do not use on raw OpenAI `fromOpenAiUsage` output where
 * `prompt_tokens` already includes `cached_tokens`.
 */
export function promptTokensOf(
  usage?: { input?: number; cacheRead?: number; cacheWrite?: number } | null,
): number {
  if (!usage) return 0;
  return (
    (num(usage.input) ?? 0) +
    (num(usage.cacheRead) ?? 0) +
    (num(usage.cacheWrite) ?? 0)
  );
}

export type TokenPricing = {
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheReadPerMillion?: number;
};

export type BudgetCheck = {
  ok: boolean;
  over: boolean;
  pct: number;
};

/**
 * Estimate turn cost in USD.
 * Returns `usage.costUsd` directly when already populated (> 0, e.g. Pi OAuth),
 * otherwise computes from `pricing` assuming `input` excludes `cacheRead`
 * (matching `promptTokensOf` / Anthropic & Pi conventions).
 */
export function estimateCostUsd(
  usage?: Partial<ChatUsage> | null,
  pricing?: TokenPricing | null,
): number | undefined {
  if (!usage) return undefined;
  const existing = num(usage.costUsd);
  if (existing !== undefined && existing > 0) return existing;
  if (!pricing) return existing;
  const inputRate = nonNeg(pricing.inputPerMillion);
  const outputRate = nonNeg(pricing.outputPerMillion);
  const cacheReadRate = nonNeg(pricing.cacheReadPerMillion);
  let cost = 0;
  let computed = false;
  if (inputRate !== undefined) {
    cost += ((nonNeg(usage.input) ?? 0) / 1_000_000) * inputRate;
    computed = true;
  }
  if (outputRate !== undefined) {
    cost += ((nonNeg(usage.output) ?? 0) / 1_000_000) * outputRate;
    computed = true;
  }
  if (cacheReadRate !== undefined) {
    cost += ((nonNeg(usage.cacheRead) ?? 0) / 1_000_000) * cacheReadRate;
    computed = true;
  }
  return computed ? cost : existing;
}

/** Check spend against a USD cap. A non-positive or non-finite cap disables enforcement. */
export function checkBudget(spentUsd: number, capUsd: number): BudgetCheck {
  const spent = nonNeg(spentUsd) ?? 0;
  if (typeof capUsd !== "number" || !Number.isFinite(capUsd) || capUsd <= 0) {
    return { ok: true, over: false, pct: 0 };
  }
  const over = spent > capUsd;
  return { ok: !over, over, pct: (spent / capUsd) * 100 };
}

export function withDuration(usage: ChatUsage, started: number): ChatUsage {
  usage.durationMs = Math.max(0, Date.now() - started);
  return usage;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nonNeg(value: unknown): number | undefined {
  const n = num(value);
  return n !== undefined && n >= 0 ? n : undefined;
}

function sum(a?: number, b?: number): number | undefined {
  if (a == null && b == null) return undefined;
  return (a ?? 0) + (b ?? 0);
}
