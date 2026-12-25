import type { IncomingMessage, ServerResponse } from "node:http";
import { StoreError } from "./errors.ts";
import type { HandlerExtras } from "./handlers/types.ts";
import type { GuildStore } from "./store.ts";
import {
  isLocalAuthority,
  json,
  pathname,
  sameOrigin,
  type RouteContext,
} from "./routes/http.ts";
import { handleA2aRoute } from "./a2a.ts";
import { handleIntegrationRoutes } from "./routes/integrations.ts";
import { handleModelRoutes } from "./routes/models.ts";
import { handleStaticRoutes } from "./routes/static.ts";
import { handleWorkspaceRoutes } from "./routes/workspace.ts";

export { isLocalAuthority, sameOrigin };

/** Shipped request handler used by the daemon process and tests. */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  store: GuildStore,
  env: NodeJS.ProcessEnv = process.env,
  extras: HandlerExtras = {},
): Promise<void> {
  const method = req.method ?? "GET";
  const path = pathname(req);

  try {
    if (!sameOrigin(req)) {
      throw new StoreError(403, "cross-origin refused");
    }

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const ctx: RouteContext = { req, res, method, path, store, env, extras };
    if (await handleStaticRoutes(ctx)) return;
    if (await handleWorkspaceRoutes(ctx)) return;
    if (await handleModelRoutes(ctx)) return;
    if (await handleIntegrationRoutes(ctx)) return;
    if (await handleA2aRoute(ctx)) return;

    json(res, 404, { error: "not_found", path });
  } catch (error) {
    if (error instanceof StoreError) {
      json(res, error.status, { error: error.message });
      return;
    }
    if (error instanceof URIError) {
      json(res, 400, { error: "invalid_url" });
      return;
    }
    console.error(error);
    json(res, 500, { error: "internal_error" });
  }
}
