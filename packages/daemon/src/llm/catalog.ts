import type { ModelsFile } from "@guild/protocol";
import { ANTIGRAVITY_PICKER_ID, antigravityStatus } from "../antigravity.ts";
import {
  CLINE_PASS_PROVIDER_ID,
  clinePassProvider,
  fetchClinePassModels,
} from "../cline-pass.ts";
import { COMMANDCODE_PICKER_ID, commandCodeStatus } from "../commandcode.ts";
import { StoreError } from "../errors.ts";
import { isFreeProvider } from "../free-model.ts";
import { readFreeScan, summarizeFreeScan } from "../free-scan.ts";
import {
  FREEBUFF_CHAT_HINT,
  FREEBUFF_CHAT_LOGIN_HINT,
  FREEBUFF_CHAT_PICKER_ID,
  isWebBridgeTarget,
  liveOrFloorModels,
  readFreebuffState,
  sessionUsable,
} from "../freebuff-chat.ts";
import { listSubscriptions } from "../oauth.ts";
import {
  OPENCODE_FREE_PROVIDER_ID,
  fetchOpenCodeFreeModels,
  isKeylessProvider,
  openCodeFreeModels,
  openCodeFreeProvider,
  probeOpenCodeFreeModels,
  selectOpenCodeFreeIds,
  type OpenCodeFreeProbe,
} from "../opencode-free.ts";
import { annotateKeyModels, attachReasoning } from "../reasoning-catalog.ts";
import { GROUP_PROVIDER_ID } from "../route-group.ts";
import {
  filterShownModels,
  maskApiKey,
  readModelsFile,
  resolveApiKey,
  shownIdsOf,
  withOpenCodeFree,
  writeModelsFile,
} from "./models-store.ts";
import { resolveLlm } from "./resolve.ts";
import { AUX_ROLES, type PublicProvider } from "./types.ts";

export async function refreshClinePassCatalog(
  dataDir: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ added: string[] }> {
  const live = await fetchClinePassModels(fetchImpl);
  if (!live.length) return { added: [] };
  const file = readModelsFile(dataDir);
  const prev = file.providers[CLINE_PASS_PROVIDER_ID] ?? clinePassProvider();
  const seen = new Set(prev.models.map((model) => model.id));
  const added = live.filter((model) => !seen.has(model.id));
  if (!added.length && file.providers[CLINE_PASS_PROVIDER_ID]) return { added: [] };
  writeModelsFile(dataDir, {
    ...file,
    providers: {
      ...file.providers,
      [CLINE_PASS_PROVIDER_ID]: {
        ...prev,
        models: [...prev.models, ...added],
      },
    },
  });
  return { added: added.map((model) => model.id) };
}

export async function refreshOpenCodeFreeCatalog(
  dataDir: string,
  force = false,
): Promise<{
  models: { id: string; name?: string }[];
  updated: boolean;
  probe?: OpenCodeFreeProbe[];
}> {
  const file = readModelsFile(dataDir);
  const prev = file.providers[OPENCODE_FREE_PROVIDER_ID] ?? openCodeFreeProvider();
  if (!force) {
    return { models: prev.models, updated: false };
  }
  const live = await fetchOpenCodeFreeModels(4_000, true);
  if (!live?.length) {
    throw new StoreError(502, "couldn't sync OpenCode Free");
  }
  const probe = await probeOpenCodeFreeModels(live);
  const keepId =
    file.default?.provider === OPENCODE_FREE_PROVIDER_ID
      ? file.default.model
      : undefined;
  const usable = selectOpenCodeFreeIds(live, probe, keepId);
  if (!usable.length) {
    return { models: prev.models, updated: false, probe };
  }
  const ids = usable;
  const models = openCodeFreeModels(ids);
  const same =
    models.length === prev.models.length &&
    models.every((row, i) => row.id === prev.models[i]?.id);
  if (!same) {
    writeModelsFile(dataDir, {
      ...file,
      providers: {
        ...file.providers,
        [OPENCODE_FREE_PROVIDER_ID]: { ...prev, models },
      },
    });
  }
  return { models, updated: !same, probe };
}

function groupPicker(file: ModelsFile) {
  const groups = file.groups ?? {};
  const models = Object.entries(groups).map(([id, group]) => ({
    id,
    name: group.name || id,
  }));
  if (!models.length) return [];
  return [
    {
      id: GROUP_PROVIDER_ID,
      name: "路由組",
      kind: "group" as const,
      ready: models.some((model) => (groups[model.id]?.members.length ?? 0) > 0),
      models,
    },
  ];
}

export function publicModels(dataDir: string, env: NodeJS.ProcessEnv = process.env) {
  const file = withOpenCodeFree(readModelsFile(dataDir));
  const providers: PublicProvider[] = Object.entries(file.providers).map(
    ([id, provider]) => {
      const key = provider.apiKey ?? "";
      const stored = !key ? "empty" : key.startsWith("$") ? "env" : "literal";
      const { keys: spare, ...rest } = provider;
      return {
        id,
        ...rest,
        models: annotateKeyModels(id, provider.models, provider.baseUrl),
        apiKey: stored === "literal" ? "" : key,
        apiKeyPreview: key ? maskApiKey(key) : "",
        keysPreview: (spare ?? []).map((item) => maskApiKey(item)),
        stored,
      };
    },
  );
  const target = resolveLlm(dataDir, env);
  const subscriptions = listSubscriptions(dataDir).map((s) => {
    const shownIds = shownIdsOf(file, s.pickerId);
    const catalog = s.models ?? [];
    return {
      ...s,
      catalog,
      shownIds,
      models: filterShownModels(catalog, shownIds),
    };
  });
  const freebuffReady = sessionUsable(dataDir);
  const freebuffState = readFreebuffState(dataDir);
  const freebuffModels = attachReasoning(
    FREEBUFF_CHAT_PICKER_ID,
    liveOrFloorModels(dataDir),
  );
  const commandCode = commandCodeStatus(dataDir, env);
  const antigravity = antigravityStatus(dataDir);
  const freebuffShown = shownIdsOf(file, FREEBUFF_CHAT_PICKER_ID);
  const webBridges = [
    {
      id: FREEBUFF_CHAT_PICKER_ID,
      pickerId: FREEBUFF_CHAT_PICKER_ID,
      name: "Freebuff Chat",
      hint: FREEBUFF_CHAT_HINT,
      loginHint: FREEBUFF_CHAT_LOGIN_HINT,
      kind: "web-bridge" as const,
      connected: freebuffReady,
      pending: Boolean(freebuffState.pending) && !freebuffReady,
      ready: freebuffReady,
      accessTier: freebuffState.accessTier,
      catalog: freebuffModels,
      shownIds: freebuffShown,
      models: filterShownModels(freebuffModels, freebuffShown),
    },
  ];
  const picker = [
    ...providers.map((p) => ({
      id: p.id,
      name: p.name || p.id,
      kind: (isKeylessProvider(p.id) || isFreeProvider(p.id) ? "keyless" : "key") as
        | "key"
        | "keyless",
      ready:
        isKeylessProvider(p.id) ||
        isFreeProvider(p.id) ||
        Boolean(resolveApiKey(p.apiKey, env) || p.stored === "literal"),
      models: attachReasoning(p.id, p.models, p.baseUrl),
    })),
    ...subscriptions.map((s) => ({
      id: s.pickerId,
      name: s.name,
      kind: "oauth" as const,
      ready: s.ready,
      models: attachReasoning(s.pickerId, s.models ?? []),
    })),
    {
      id: COMMANDCODE_PICKER_ID,
      name: "Command Code",
      kind: "commandcode" as const,
      ready: commandCode.ready,
      models: filterShownModels(
        commandCode.catalog,
        shownIdsOf(file, COMMANDCODE_PICKER_ID),
      ),
    },
    {
      id: ANTIGRAVITY_PICKER_ID,
      name: "Antigravity",
      kind: "antigravity" as const,
      ready: antigravity.ready,
      models: filterShownModels(
        antigravity.catalog,
        shownIdsOf(file, ANTIGRAVITY_PICKER_ID),
      ),
    },
    {
      id: FREEBUFF_CHAT_PICKER_ID,
      name: "Freebuff Chat",
      kind: "web-bridge" as const,
      ready: freebuffReady,
      models: filterShownModels(freebuffModels, freebuffShown),
    },
    ...groupPicker(file),
  ];
  return {
    default: file.default ?? null,
    reasoning: file.reasoning ?? "",
    fast: Boolean(file.fast),
    aux: file.aux ?? {},
    auxRoles: AUX_ROLES,
    recent: file.recent ?? [],
    providers,
    subscriptions,
    commandCode: {
      ...commandCode,
      shownIds: shownIdsOf(file, COMMANDCODE_PICKER_ID),
      models: filterShownModels(commandCode.catalog, shownIdsOf(file, COMMANDCODE_PICKER_ID)),
    },
    antigravity: {
      ...antigravity,
      shownIds: shownIdsOf(file, ANTIGRAVITY_PICKER_ID),
      models: filterShownModels(antigravity.catalog, shownIdsOf(file, ANTIGRAVITY_PICKER_ID)),
    },
    webBridges,
    picker,
    groups: file.groups ?? {},
    freeScan: summarizeFreeScan(readFreeScan(dataDir)),
    active: target
      ? {
          provider: target.providerId,
          model: target.model,
          ready: isWebBridgeTarget(target)
            ? Boolean(target.sessionReady)
            : true,
        }
      : null,
  };
}
