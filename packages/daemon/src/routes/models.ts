import type { ModelsFile } from "@guild/protocol";
import { antigravityStatus, refreshAntigravityCatalog } from "../antigravity.ts";
import {
  clearCommandCodeState,
  commandCodeStatus,
  refreshCommandCodeCatalog,
  saveCommandCodeApiKey,
} from "../commandcode.ts";
import {
  cancelCommandCodeLogin,
  pollCommandCodeLogin,
  startCommandCodeLogin,
} from "../commandcode-login.ts";
import {
  doctorFreebuff,
  freebuffWebStatus,
  logoutFreebuff,
  pollFreebuffLogin,
  startFreebuffLogin,
} from "../freebuff-bridge.ts";
import {
  mergeModelsFile,
  refreshClinePassCatalog,
  refreshOpenCodeFreeCatalog,
  refreshReasoningCatalog,
  setShownModels,
} from "../llm.ts";
import {
  completeLogin,
  listSubscriptions,
  logoutOAuth,
  pollLogin,
  refreshCodexCatalog,
  refreshCopilotCatalog,
  refreshXaiCatalog,
  startLogin,
} from "../oauth.ts";
import {
  asRecord,
  freebuffHttpDisabled,
  json,
  modelsPayload,
  readJson,
  str,
  type RouteContext,
} from "./http.ts";

export async function handleModelRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, path, store, env, extras } = ctx;

  if (method === "GET" && path === "/settings/models") {
    await refreshCopilotCatalog(store.dataDir);
    await refreshXaiCatalog(store.dataDir);
    await refreshCodexCatalog(store.dataDir);
    await refreshClinePassCatalog(store.dataDir).catch(() => {});
    await refreshOpenCodeFreeCatalog(store.dataDir);
    await refreshCommandCodeCatalog(store.dataDir, env).catch(() => {});
    await refreshReasoningCatalog().catch(() => {});
    json(res, 200, modelsPayload(store.dataDir, extras, env));
    return true;
  }
  if (method === "POST" && path === "/settings/models/opencode-free/sync") {
    const refreshed = await refreshOpenCodeFreeCatalog(store.dataDir, true);
    json(res, 200, {
      ...modelsPayload(store.dataDir, extras, env),
      probe: refreshed.probe ?? [],
    });
    return true;
  }
  if (method === "PUT" && path === "/settings/models") {
    const body = asRecord(await readJson(req));
    const providers = body.providers;
    const patch: Partial<ModelsFile> = {};
    if (providers && typeof providers === "object" && !Array.isArray(providers)) {
      patch.providers = providers as ModelsFile["providers"];
    }
    if (Object.hasOwn(body, "default")) {
      patch.default =
        body.default && typeof body.default === "object"
          ? {
              provider: str(body.default as Record<string, unknown>, "provider"),
              model: str(body.default as Record<string, unknown>, "model"),
            }
          : null;
    }
    if (typeof body.reasoning === "string") {
      patch.reasoning = body.reasoning as ModelsFile["reasoning"];
    }
    if (typeof body.fast === "boolean") patch.fast = body.fast;
    if (Object.hasOwn(body, "aux") && body.aux && typeof body.aux === "object") {
      patch.aux = body.aux as ModelsFile["aux"];
    }
    if (
      Object.hasOwn(body, "groups") &&
      body.groups &&
      typeof body.groups === "object" &&
      !Array.isArray(body.groups)
    ) {
      patch.groups = body.groups as ModelsFile["groups"];
    }
    mergeModelsFile(store.dataDir, patch);
    json(res, 200, modelsPayload(store.dataDir, extras, env));
    return true;
  }

  if (method === "GET" && path === "/settings/oauth") {
    if (extras.oauth === false) {
      json(res, 200, { subscriptions: [] });
      return true;
    }
    await refreshCopilotCatalog(store.dataDir);
    await refreshXaiCatalog(store.dataDir);
    await refreshCodexCatalog(store.dataDir);
    json(res, 200, { subscriptions: listSubscriptions(store.dataDir) });
    return true;
  }
  const oauthLogin = path.match(/^\/settings\/oauth\/([^/]+)\/login$/);
  if (oauthLogin && method === "POST") {
    if (extras.oauth === false) {
      json(res, 503, { error: "oauth_disabled" });
      return true;
    }
    json(res, 200, await startLogin(store.dataDir, decodeURIComponent(oauthLogin[1])));
    return true;
  }
  const oauthPoll = path.match(/^\/settings\/oauth\/([^/]+)\/poll$/);
  if (oauthPoll && method === "POST") {
    if (extras.oauth === false) {
      json(res, 503, { error: "oauth_disabled" });
      return true;
    }
    json(res, 200, await pollLogin(store.dataDir, decodeURIComponent(oauthPoll[1])));
    return true;
  }
  const oauthComplete = path.match(/^\/settings\/oauth\/([^/]+)\/complete$/);
  if (oauthComplete && method === "POST") {
    if (extras.oauth === false) {
      json(res, 503, { error: "oauth_disabled" });
      return true;
    }
    const body = asRecord(await readJson(req));
    json(
      res,
      200,
      await completeLogin(store.dataDir, decodeURIComponent(oauthComplete[1]), {
        code: str(body, "code") || undefined,
        url: str(body, "url") || undefined,
      }),
    );
    return true;
  }
  const oauthLogout = path.match(/^\/settings\/oauth\/([^/]+)\/logout$/);
  if (oauthLogout && method === "POST") {
    if (extras.oauth === false) {
      json(res, 503, { error: "oauth_disabled" });
      return true;
    }
    json(res, 200, await logoutOAuth(store.dataDir, decodeURIComponent(oauthLogout[1])));
    return true;
  }

  if (method === "GET" && path === "/settings/web") {
    if (freebuffHttpDisabled(extras, env)) {
      json(res, 200, { bridges: [] });
      return true;
    }
    json(res, 200, { bridges: [freebuffWebStatus(store.dataDir)] });
    return true;
  }
  if (method === "POST" && path === "/settings/web/freebuff-chat/login") {
    if (freebuffHttpDisabled(extras, env)) {
      json(res, 503, { error: "freebuff_disabled" });
      return true;
    }
    json(res, 200, await startFreebuffLogin(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/web/freebuff-chat/poll") {
    if (freebuffHttpDisabled(extras, env)) {
      json(res, 503, { error: "freebuff_disabled" });
      return true;
    }
    json(res, 200, await pollFreebuffLogin(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/web/freebuff-chat/logout") {
    if (freebuffHttpDisabled(extras, env)) {
      json(res, 503, { error: "freebuff_disabled" });
      return true;
    }
    json(res, 200, await logoutFreebuff(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/web/freebuff-chat/doctor") {
    if (freebuffHttpDisabled(extras, env)) {
      json(res, 503, { error: "freebuff_disabled" });
      return true;
    }
    json(res, 200, await doctorFreebuff(store.dataDir));
    return true;
  }

  if (method === "GET" && path === "/settings/commandcode") {
    json(res, 200, pollCommandCodeLogin(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/commandcode/login") {
    json(res, 200, await startCommandCodeLogin(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/commandcode/poll") {
    json(res, 200, pollCommandCodeLogin(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/commandcode/logout") {
    cancelCommandCodeLogin(store.dataDir);
    clearCommandCodeState(store.dataDir);
    json(res, 200, commandCodeStatus(store.dataDir, env));
    return true;
  }
  if (method === "POST" && path === "/settings/commandcode/key") {
    const body = asRecord(await readJson(req));
    const status = await saveCommandCodeApiKey(store.dataDir, str(body, "apiKey"));
    await refreshCommandCodeCatalog(store.dataDir, env, true).catch(() => {});
    json(res, 200, { ...status, models: commandCodeStatus(store.dataDir, env).models });
    return true;
  }
  if (method === "PATCH" && path === "/settings/shown") {
    const body = asRecord(await readJson(req));
    const id = str(body, "id");
    if (!id) {
      json(res, 400, { error: "id required" });
      return true;
    }
    const raw = body.shownIds;
    const shownIds =
      raw == null
        ? null
        : Array.isArray(raw)
          ? raw
              .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
              .map((item) => item.trim())
          : undefined;
    if (shownIds === undefined) {
      json(res, 400, { error: "shownIds required" });
      return true;
    }
    setShownModels(store.dataDir, id, shownIds);
    json(res, 200, modelsPayload(store.dataDir, extras, env));
    return true;
  }
  if (method === "POST" && path === "/settings/commandcode/sync") {
    const models = await refreshCommandCodeCatalog(store.dataDir, env, true);
    json(res, 200, {
      ...modelsPayload(store.dataDir, extras, env),
      synced: models.length,
    });
    return true;
  }
  if (method === "GET" && path === "/settings/antigravity") {
    json(res, 200, antigravityStatus(store.dataDir));
    return true;
  }
  if (method === "POST" && path === "/settings/antigravity/sync") {
    const models = await refreshAntigravityCatalog(store.dataDir);
    json(res, 200, {
      ...modelsPayload(store.dataDir, extras, env),
      synced: models.length,
    });
    return true;
  }

  return false;
}
