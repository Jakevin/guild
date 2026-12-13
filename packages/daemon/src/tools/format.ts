import { homedir } from "node:os";
import { dirname } from "node:path";
import { resolveToolPath } from "../workspace.ts";
import type { ToolTrace } from "./types.ts";

const HOME = homedir();
const TRACE_CAP = 1_200;

export function hostContext(): string {
  return `Runtime: ${process.platform}/${process.arch} Node ${process.versions.node}, home=${HOME}.`;
}

export function formatToolTranscript(traces: ToolTrace[]): string {
  if (!traces.length) return "";
  const blocks = traces.map((trace) => {
    const header =
      trace.name === "run"
        ? `$ ${String(trace.args.command ?? "").trim()}`
        : trace.name === "write"
          ? `write ${String(trace.args.path ?? "")}`
          : `${trace.name} ${String(trace.args.path ?? "")}`;
    const body =
      trace.text.length > TRACE_CAP
        ? `${trace.text.slice(0, TRACE_CAP)}\n… truncated …`
        : trace.text;
    return `${header}\n${body}`;
  });
  return `本機\n${blocks.join("\n\n")}`;
}

export function skillKey(value: string): string {
  return value.trim().replace(/^\/+/, "").toLowerCase();
}

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function skillBundleDir(filePath: string): string {
  return dirname(resolveToolPath(filePath, HOME));
}

export function renderSkillContent(
  name: string,
  body: string,
  resourceDir?: string,
): string {
  const resources = resourceDir
    ? `Base directory for this skill: ${resourceDir}\nResolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.`
    : `Resources for this skill are managed by Guild.\nLoad referenced resources only as needed.`;
  return [
    `<skill_content name="${xmlEscape(name)}">`,
    "<skill_resources>",
    resources,
    "</skill_resources>",
    "<skill_instructions>",
    body.trim(),
    "</skill_instructions>",
    "</skill_content>",
  ].join("\n");
}
