import type { AuxRole, ChatUsage, LlmApi, ProviderEntry } from "@guild/protocol";
import type { LoopBeat } from "../harness.ts";
import type { LlmFailureKind } from "../route-group.ts";
import type { ToolTrace } from "../tools.ts";

export const AUX_ROLES: { id: AuxRole; name: string; hint: string }[] = [
  { id: "vision", name: "Vision", hint: "Image analysis" },
  { id: "web", name: "Web extract", hint: "Page summarization" },
  { id: "spawn", name: "SubAgent", hint: "explorer / worker / reviewer" },
  {
    id: "classifier",
    name: "Classifier",
    hint: "Typed pass/fail/route, no thinking",
  },
];

export const CONFIGURABLE_AUX = new Set(AUX_ROLES.map((role) => role.id));

export type PublicProvider = ProviderEntry & {
  id: string;
  stored: "empty" | "env" | "literal";
  apiKeyPreview: string;
  keysPreview?: string[];
};

export type LlmTarget = {
  providerId: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  api: LlmApi;
  headers?: Record<string, string>;
  accountId?: string;
  transport?: "http" | "oauth" | "commandcode" | "antigravity";
  contextWindow?: number;
  fetch?: typeof fetch;
};

export type DispatchResult = {
  text: string;
  traces: ToolTrace[];
  thinking: string;
  beats?: LoopBeat[];
  usage?: ChatUsage;
  failureKind?: LlmFailureKind;
};

export type OpenAiStreamMessage = {
  content: string;
  reasoning: string;
  toolCalls: { id: string; name: string; arguments: string }[];
};
