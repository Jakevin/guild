import { stripMentionNoise } from "./mention.ts";

export type SlashCommandMeta = {
  name: string;
  description: string;
  usage: string;
};

/** Built-in slash command metadata. */
export const BUILTIN_SLASH_COMMANDS: readonly SlashCommandMeta[] = [
  {
    name: "handoff",
    description:
      "Create a clean child room seeded with a concise handoff brief instead of stacked summaries.",
    usage: "/handoff [goal or room name]",
  },
];

/** `/slug` tokens in a user message. Leading slash after start or whitespace. */
export function slashNames(text: string): string[] {
  const scan = stripMentionNoise(text);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of scan.matchAll(/(?:^|\s)\/([A-Za-z0-9_.-]+)/g)) {
    const key = row[1].toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}
