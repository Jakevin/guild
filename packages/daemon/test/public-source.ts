import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SCRIPT_RE = /<script\b[^>]*\bsrc="\/((?:shared|chat|pages)\/[a-z0-9-]+\.js)(?:\?[^"]*)?"/g;
const CSS_IMPORT_RE = /@import\s+url\("\/([a-z0-9-]+\.css)(?:\?[^"]*)?"\);/g;

/**
 * Read an HTML page in src/public along with all local /shared/*.js, /chat/*.js,
 * and /pages/*.js script modules it references so regex-based UI source tests
 * observe the full bundle.
 */
export function readPageBundle(htmlPath: string): string {
  const html = readFileSync(htmlPath, "utf8");
  const publicDir = dirname(htmlPath);
  const parts = [html];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  SCRIPT_RE.lastIndex = 0;
  while ((match = SCRIPT_RE.exec(html))) {
    const rel = match[1];
    if (seen.has(rel)) continue;
    seen.add(rel);
    parts.push(readFileSync(join(publicDir, rel), "utf8"));
  }
  return parts.join("\n");
}

/**
 * Read a CSS file in src/public along with any local @import url("/...css") stylesheets.
 */
export function readCssBundle(cssPath: string): string {
  const css = readFileSync(cssPath, "utf8");
  const publicDir = dirname(cssPath);
  const parts: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  CSS_IMPORT_RE.lastIndex = 0;
  while ((match = CSS_IMPORT_RE.exec(css))) {
    const rel = match[1];
    if (seen.has(rel)) continue;
    seen.add(rel);
    parts.push(readFileSync(join(publicDir, rel), "utf8"));
  }
  parts.push(css);
  return parts.join("\n");
}

export async function fetchPageBundle(origin: string, html: string): Promise<string> {
  const parts = [html];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  SCRIPT_RE.lastIndex = 0;
  while ((match = SCRIPT_RE.exec(html))) {
    const rel = match[1];
    if (seen.has(rel)) continue;
    seen.add(rel);
    const res = await fetch(`${origin}/${rel}`);
    if (!res.ok) {
      throw new Error(`GET /${rel} returned ${res.status}`);
    }
    parts.push(await res.text());
  }
  return parts.join("\n");
}
