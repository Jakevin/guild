import type { BenchListing, LibraryKind } from "@guild/protocol";
import { StoreError } from "../errors.ts";
import { generateMarkdown, type GenerateKind } from "../generate.ts";
import { draftListingFromUrl } from "../listing-draft.ts";
import {
  importHostMcp,
  listGuildMcp,
  listHostMcp,
  publicMcpServer,
  removeGuildMcp,
  upsertGuildMcp,
} from "../mcp.ts";
import {
  cleanSkillDescription,
  importFromGithub,
  importFromUrl,
} from "../skill-import.ts";
import type { GuildStore } from "../store.ts";

export function listBench(store: GuildStore): BenchListing {
  const main = store.mainBotId();
  return store.listBots().map((bot) =>
    bot.id === main ? { ...bot, main: true } : bot,
  );
}

export function listLibrary(store: GuildStore, kind: LibraryKind) {
  const items = store.listLibrary(kind);
  if (kind !== "skills" && kind !== "subagents") return items;
  return items.map((item) => {
    const cleaned = cleanSkillDescription(item.description, item.body);
    return cleaned === (item.description ?? "")
      ? item
      : { ...item, description: cleaned };
  });
}

/** HTTP surfaces never carry `launch.env` values; see `publicMcpServer`. */
export function listMcpServers(store: GuildStore) {
  return listGuildMcp(store.dataDir).map(publicMcpServer);
}

export function listHostMcpServers() {
  return listHostMcp().map(publicMcpServer);
}

export function createMcpServer(
  store: GuildStore,
  input: {
    name: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    url?: string;
  },
) {
  try {
    return publicMcpServer(
      upsertGuildMcp(store.dataDir, input.name, {
        command: input.command || "",
        args: input.args || [],
        env: input.env,
        cwd: input.cwd,
        url: input.url,
      }),
    );
  } catch (error) {
    throw new StoreError(
      400,
      error instanceof Error ? error.message : "invalid mcp server",
    );
  }
}

export function importMcpServer(store: GuildStore, hostId: string) {
  try {
    return publicMcpServer(importHostMcp(store.dataDir, hostId));
  } catch (error) {
    throw new StoreError(
      404,
      error instanceof Error ? error.message : "host mcp not found",
    );
  }
}

export function deleteMcpServer(store: GuildStore, name: string) {
  try {
    return removeGuildMcp(store.dataDir, name);
  } catch (error) {
    throw new StoreError(
      404,
      error instanceof Error ? error.message : "mcp server not found",
    );
  }
}

export function createLibraryItem(
  store: GuildStore,
  kind: LibraryKind,
  input: { name: string; body?: string; slug?: string; description?: string },
) {
  return store.createLibrary(kind, input);
}

export async function importSkills(
  store: GuildStore,
  input: { source: string; url?: string; repo?: string },
  fetchImpl: typeof fetch = fetch,
) {
  const source = input.source.trim();
  const drafts =
    source === "github"
      ? await importFromGithub(input.repo ?? input.url ?? "", fetchImpl)
      : source === "url"
        ? await importFromUrl(input.url ?? "", fetchImpl)
        : (() => {
            throw new StoreError(400, "source must be url or github");
          })();
  return drafts.map((draft) =>
    store.createLibrary("skills", {
      name: draft.name,
      body: draft.body,
      description: draft.description,
      slug: draft.slug,
    }),
  );
}

export async function draftListing(
  url: string,
  fetchImpl: typeof fetch = fetch,
) {
  return draftListingFromUrl(url, fetchImpl);
}

export async function generateKind(
  store: GuildStore,
  kind: string,
  prompt: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    kind !== "soul" &&
    kind !== "agent" &&
    kind !== "position" &&
    kind !== "skill" &&
    kind !== "subagent"
  ) {
    throw new StoreError(400, "kind must be soul, agent, position, skill, or subagent");
  }
  return generateMarkdown(kind as GenerateKind, prompt, env, store.dataDir);
}
