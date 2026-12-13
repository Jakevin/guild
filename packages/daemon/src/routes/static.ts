import { existsSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { generatedDir, isSafeGeneratedName } from "../image-gen.ts";
import {
  allowedWorkspaceWritePath,
  resolveToolPath,
  workspaceFromEnv,
} from "../workspace.ts";
import { json, requestUrl, send, type RouteContext } from "./http.ts";

const LOCAL_IMAGE_CAP = 12 * 1024 * 1024;
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

const PAGES: Record<string, { file: string; type: string }> = {
  "/": { file: "chat.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "chat.html", type: "text/html; charset=utf-8" },
  "/library": { file: "library.html", type: "text/html; charset=utf-8" },
  "/subagents": { file: "library.html", type: "text/html; charset=utf-8" },
  "/subagents/add": { file: "subagents-add.html", type: "text/html; charset=utf-8" },
  "/mcp": { file: "library.html", type: "text/html; charset=utf-8" },
  "/mcp/add": { file: "mcp-add.html", type: "text/html; charset=utf-8" },
  "/studio": { file: "studio.html", type: "text/html; charset=utf-8" },
  "/skills/add": { file: "skills-add.html", type: "text/html; charset=utf-8" },
  "/chat": { file: "chat.html", type: "text/html; charset=utf-8" },
  "/m": { file: "mobile.html", type: "text/html; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/tokens.css": { file: "tokens.css", type: "text/css; charset=utf-8" },
  "/chat.css": { file: "chat.css", type: "text/css; charset=utf-8" },
  "/mobile.css": { file: "mobile.css", type: "text/css; charset=utf-8" },
  "/md.js": { file: "md.js", type: "text/javascript; charset=utf-8" },
  "/i18n.js": { file: "i18n.js", type: "text/javascript; charset=utf-8" },
  "/buddy.js": { file: "buddy.js", type: "text/javascript; charset=utf-8" },
  "/favicon.ico": { file: "favicon.ico", type: "image/x-icon" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
  "/favicon-16.svg": { file: "favicon-16.svg", type: "image/svg+xml" },
  "/favicon-32.png": { file: "favicon-32.png", type: "image/png" },
  "/favicon-16.png": { file: "favicon-16.png", type: "image/png" },
  "/settings": { file: "settings.html", type: "text/html; charset=utf-8" },
  "/settings/subs": { file: "settings.html", type: "text/html; charset=utf-8" },
  "/settings/keys": { file: "settings.html", type: "text/html; charset=utf-8" },
};

function localImageType(path: string): string | null {
  const ext = extname(path).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  return null;
}

export async function handleStaticRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, path, store, env } = ctx;
  if (method !== "GET") return false;

  if (/^\/edit\/[^/]+$/.test(path)) {
    const html = readFileSync(`${PUBLIC}studio.html`);
    send(res, 200, "text/html; charset=utf-8", html);
    return true;
  }

  const page = PAGES[path];
  if (page) {
    const file = `${PUBLIC}${page.file}`;
    if (!existsSync(file)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const body = readFileSync(file);
    const extra: Record<string, string> = page.type.startsWith("image/")
      ? { "cache-control": "public, max-age=86400" }
      : {};
    send(res, 200, page.type, body, extra);
    return true;
  }

  const moduleMatch = path.match(/^\/(shared|chat|pages)\/([a-z0-9-]+)\.js$/);
  if (moduleMatch) {
    const file = `${PUBLIC}${moduleMatch[1]}/${moduleMatch[2]}.js`;
    if (!existsSync(file)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    send(res, 200, "text/javascript; charset=utf-8", readFileSync(file));
    return true;
  }

  if (path === "/local") {
    const raw = requestUrl(req).searchParams.get("p") || "";
    const type = localImageType(raw);
    if (!raw.startsWith("/") || raw.includes("\0") || raw.includes("..") || !type) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const target = resolveToolPath(raw);
    if (!allowedWorkspaceWritePath(target, workspaceFromEnv(env), store.dataDir)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    if (!existsSync(target)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const st = statSync(target);
    if (!st.isFile() || st.size > LOCAL_IMAGE_CAP) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const bytes = readFileSync(target);
    res.writeHead(200, {
      "content-type": type,
      "content-length": bytes.length,
      "cache-control": "private, max-age=60",
      "x-content-type-options": "nosniff",
    });
    res.end(bytes);
    return true;
  }

  if (path.startsWith("/generated/")) {
    const name = decodeURIComponent(path.slice("/generated/".length));
    if (!isSafeGeneratedName(name)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const file = `${generatedDir(store.dataDir)}/${name}`;
    if (!existsSync(file)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const type = name.endsWith(".png")
      ? "image/png"
      : name.endsWith(".webp")
        ? "image/webp"
        : name.endsWith(".gif")
          ? "image/gif"
          : name.endsWith(".mp3")
            ? "audio/mpeg"
            : "image/jpeg";
    const bytes = readFileSync(file);
    res.writeHead(200, {
      "content-type": type,
      "content-length": bytes.length,
      "cache-control": "private, max-age=86400",
    });
    res.end(bytes);
    return true;
  }

  if (path.startsWith("/rpg/")) {
    const name = path.slice(5);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const file = `${PUBLIC}rpg/${name}`;
    if (!existsSync(file)) {
      json(res, 404, { error: "not_found", path });
      return true;
    }
    const type = name.endsWith(".png")
      ? "image/png"
      : name.endsWith(".jpg") || name.endsWith(".jpeg")
        ? "image/jpeg"
        : "application/octet-stream";
    send(res, 200, type, readFileSync(file));
    return true;
  }

  return false;
}
