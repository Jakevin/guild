import type { MutableModels } from "@earendil-works/pi-ai";
import { asRecord, getCredentialStore } from "../storage.ts";

export const copilotCatalogAt = new Map<string, number>();
export const COPILOT_CATALOG_TTL_MS = 30_000;
const COPILOT_API_VERSION = "2026-06-01";

export function copilotAllowedIds(dataDir: string): string[] | undefined {
  const cred = getCredentialStore(dataDir).peek("github-copilot");
  if (cred?.type !== "oauth") return undefined;
  if (!Array.isArray(cred.availableModelIds)) return undefined;
  return cred.availableModelIds.filter((item) => typeof item === "string");
}

export function copilotSkuFromToken(token: string): string | undefined {
  const match = token.match(/(?:^|;)sku=([^;]+)/);
  return match?.[1];
}

/** Free / Student Copilot may only use auto model selection. */
export function isCopilotAutoOnlySku(sku?: string): boolean {
  if (!sku) return false;
  const key = sku.toLowerCase();
  if (/(?:^|_)(?:pro|business|enterprise|max)(?:_|$)/.test(key) && !/free/.test(key)) {
    return false;
  }
  return /free|student|edu/.test(key);
}

function copilotPeekSku(dataDir: string): string | undefined {
  const cred = getCredentialStore(dataDir).peek("github-copilot");
  if (cred?.type !== "oauth") return undefined;
  return copilotSkuFromToken(cred.access);
}

export function copilotAutoOnly(dataDir: string): boolean {
  return isCopilotAutoOnlySku(copilotPeekSku(dataDir));
}

function copilotSkuAllowsModel(
  item: Record<string, unknown>,
  sku?: string,
): boolean {
  const billing = asRecord(item.billing);
  const restricted = billing?.restricted_to;
  if (!Array.isArray(restricted) || !restricted.length) return true;
  if (!sku) return true;
  return restricted.includes(sku);
}

export function parseCopilotPickerIds(
  raw: unknown,
  allowPolicyFallback: boolean,
  sku?: string,
): string[] {
  const data = asRecord(raw)?.data;
  if (!Array.isArray(data)) return [];
  const pickerIds: string[] = [];
  const policyEnabledIds: string[] = [];
  for (const rawItem of data) {
    const item = asRecord(rawItem);
    const id = item?.id;
    if (!item || typeof id !== "string") continue;
    const capabilities = asRecord(item.capabilities);
    const supports = asRecord(capabilities?.supports);
    if (supports?.tool_calls === false) continue;
    if (!copilotSkuAllowsModel(item, sku)) continue;
    const policy = asRecord(item.policy);
    if (item.model_picker_enabled === true && policy?.state !== "disabled") {
      pickerIds.push(id);
    }
    if (policy?.state === "enabled") policyEnabledIds.push(id);
  }
  return pickerIds.length > 0 || !allowPolicyFallback ? pickerIds : policyEnabledIds;
}

/** IDE headers Copilot requires. Missing X-GitHub-Api-Version looks like a named-model 400. */
export function copilotIdeHeaders(sessionToken?: string): Record<string, string> {
  return {
    "User-Agent": "GitHubCopilotChat/0.35.0",
    "Editor-Version": "vscode/1.107.0",
    "Editor-Plugin-Version": "copilot-chat/0.35.0",
    "Copilot-Integration-Id": "vscode-chat",
    "X-GitHub-Api-Version": COPILOT_API_VERSION,
    ...(sessionToken ? { "Copilot-Session-Token": sessionToken } : {}),
  };
}

export function copilotAuthHeaders(
  token: string,
  sessionToken?: string,
): Record<string, string> {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    ...copilotIdeHeaders(sessionToken),
  };
}

export function copilotModelForId(
  models: MutableModels,
  id: string,
): ReturnType<MutableModels["getModel"]> {
  const exact = models.getModel("github-copilot", id);
  if (exact) return exact;
  const template = models
    .getModels("github-copilot")
    .find((model) => model.api === "openai-responses");
  if (!template) return undefined;
  return { ...template, id, name: id };
}
