import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publishRoomEvent } from "./events.ts";

export type ApprovalDecision = "allow" | "ask" | "deny";

export type ApprovalRule = {
  /** Exact tool name or trailing/inline '*' glob (e.g. "run", "mcp__*", "*"). */
  tool: string;
  /** Optional glob matched against target/command or serialized args. */
  pattern?: string;
  decision: ApprovalDecision;
  reason?: string;
};

export type ApprovalPolicyFile = {
  deny?: Array<Omit<ApprovalRule, "decision"> & { decision?: ApprovalDecision }>;
  ask?: Array<Omit<ApprovalRule, "decision"> & { decision?: ApprovalDecision }>;
  allow?: Array<Omit<ApprovalRule, "decision"> & { decision?: ApprovalDecision }>;
  rules?: ApprovalRule[];
};

export type ApprovalEvaluation = {
  decision: ApprovalDecision;
  source: "deny" | "ask" | "mode" | "allow";
  rule?: ApprovalRule;
};

export type PendingApproval = {
  id: string;
  roomId: string;
  botId: string;
  tool: string;
  target?: string;
  reason?: string;
  createdAt: string;
};

type Waiter = {
  pending: PendingApproval;
  signal?: AbortSignal;
  resolve: (allow: boolean) => void;
  onAbort?: () => void;
};

const waiters = new Map<string, Waiter>();

export function approvalConfigPath(dataDir: string): string {
  return join(dataDir, "approvals.json");
}

function isDecision(value: unknown): value is ApprovalDecision {
  return value === "allow" || value === "ask" || value === "deny";
}

function normalizeRule(
  raw: unknown,
  fallbackDecision?: ApprovalDecision,
): ApprovalRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const tool = typeof rec.tool === "string" ? rec.tool.trim() : "";
  if (!tool) return null;
  const decision = isDecision(rec.decision) ? rec.decision : fallbackDecision;
  if (!decision) return null;
  const rule: ApprovalRule = { tool, decision };
  if (typeof rec.pattern === "string" && rec.pattern.trim()) {
    rule.pattern = rec.pattern.trim();
  }
  if (typeof rec.reason === "string" && rec.reason.trim()) {
    rule.reason = rec.reason.trim();
  }
  return rule;
}

export function loadApprovalPolicy(dataDir: string): ApprovalRule[] {
  const path = approvalConfigPath(dataDir);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ApprovalPolicyFile;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const rules: ApprovalRule[] = [];
    for (const entry of parsed.deny ?? []) {
      const rule = normalizeRule(entry, "deny");
      if (rule) rules.push(rule);
    }
    for (const entry of parsed.ask ?? []) {
      const rule = normalizeRule(entry, "ask");
      if (rule) rules.push(rule);
    }
    for (const entry of parsed.allow ?? []) {
      const rule = normalizeRule(entry, "allow");
      if (rule) rules.push(rule);
    }
    for (const entry of parsed.rules ?? []) {
      const rule = normalizeRule(entry);
      if (rule) rules.push(rule);
    }
    return rules;
  } catch {
    return [];
  }
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function matchGlob(pattern: string, value: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return value === pattern;
  return globToRegExp(pattern).test(value);
}

function matchTargetPattern(pattern: string, candidate: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return candidate.includes(pattern);
  return globToRegExp(pattern).test(candidate);
}

function targetText(target?: string, args?: unknown): string {
  if (typeof target === "string" && target.length > 0) return target;
  if (args === undefined) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args);
  } catch {
    return "";
  }
}

function ruleMatches(rule: ApprovalRule, tool: string, candidate: string): boolean {
  if (!matchGlob(rule.tool, tool)) return false;
  if (!rule.pattern) return true;
  return matchTargetPattern(rule.pattern, candidate);
}

/**
 * Evaluate a tool action with strict precedence:
 *   deny > ask > mode > allow
 */
export function evaluateApproval(input: {
  tool: string;
  target?: string;
  args?: unknown;
  modeDecision?: ApprovalDecision;
  defaultDecision?: ApprovalDecision;
  rules?: ApprovalRule[];
  dataDir?: string;
}): ApprovalEvaluation {
  const tool = input.tool.trim();
  const candidate = targetText(input.target, input.args);
  const rules =
    input.rules ?? (input.dataDir ? loadApprovalPolicy(input.dataDir) : []);

  for (const rule of rules) {
    if (rule.decision === "deny" && ruleMatches(rule, tool, candidate)) {
      return { decision: "deny", source: "deny", rule };
    }
  }
  for (const rule of rules) {
    if (rule.decision === "ask" && ruleMatches(rule, tool, candidate)) {
      return { decision: "ask", source: "ask", rule };
    }
  }
  if (input.modeDecision) {
    return { decision: input.modeDecision, source: "mode" };
  }
  for (const rule of rules) {
    if (rule.decision === "allow" && ruleMatches(rule, tool, candidate)) {
      return { decision: "allow", source: "allow", rule };
    }
  }
  return {
    decision: input.defaultDecision ?? "allow",
    source: "allow",
  };
}

function finishWaiter(id: string, allow: boolean): boolean {
  const waiter = waiters.get(id);
  if (!waiter) return false;
  waiters.delete(id);
  if (waiter.signal && waiter.onAbort) {
    waiter.signal.removeEventListener("abort", waiter.onAbort);
  }
  waiter.resolve(allow);
  publishRoomEvent(waiter.pending.roomId, "approval", {
    action: "resolved",
    id,
    allowed: allow,
    botId: waiter.pending.botId,
    tool: waiter.pending.tool,
  });
  return true;
}

export function requestApproval(input: {
  id?: string;
  roomId: string;
  botId: string;
  tool: string;
  target?: string;
  reason?: string;
  signal?: AbortSignal;
  onWait?: (pending: PendingApproval) => void;
}): Promise<boolean> {
  if (input.signal?.aborted) return Promise.resolve(false);
  const roomId = input.roomId.trim();
  const botId = input.botId.trim();
  const tool = input.tool.trim();
  if (!roomId || !tool) return Promise.resolve(false);
  const id = input.id?.trim() || randomUUID();
  const pending: PendingApproval = {
    id,
    roomId,
    botId,
    tool,
    ...(input.target ? { target: input.target } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
    createdAt: new Date().toISOString(),
  };

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      finishWaiter(id, false);
    };
    const waiter: Waiter = {
      pending,
      signal: input.signal,
      resolve,
      onAbort,
    };
    waiters.set(id, waiter);
    if (input.signal) {
      input.signal.addEventListener("abort", onAbort, { once: true });
    }
    publishRoomEvent(roomId, "approval", {
      action: "request",
      approval: pending,
    });
    input.onWait?.(pending);
  });
}

export function resolveApproval(id: string, allow: boolean): boolean {
  return finishWaiter(id.trim(), allow);
}

export function abortApprovals(roomId: string, botId?: string): number {
  const room = roomId.trim();
  const bot = botId?.trim();
  let count = 0;
  for (const [id, waiter] of [...waiters]) {
    if (waiter.pending.roomId !== room) continue;
    if (bot !== undefined && bot !== "" && waiter.pending.botId !== bot) continue;
    if (finishWaiter(id, false)) count += 1;
  }
  return count;
}

export function listPendingApprovals(roomId?: string): PendingApproval[] {
  const room = roomId?.trim();
  const out: PendingApproval[] = [];
  for (const waiter of waiters.values()) {
    if (room && waiter.pending.roomId !== room) continue;
    out.push(waiter.pending);
  }
  return out;
}

export function getPendingApproval(id: string): PendingApproval | null {
  return waiters.get(id.trim())?.pending ?? null;
}
