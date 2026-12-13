import type { ModelRef } from "@guild/protocol";
import { StoreError } from "../errors.ts";
import { pickSkills, type SkillPickInput } from "../generate.ts";
import { listHostSkills, type HostSkill } from "../host-skills.ts";
import type { GuildStore } from "../store.ts";
import type { MarkdownDraft } from "./types.ts";

export function getMainBot(store: GuildStore) {
  const id = store.mainBotId();
  const bot = id ? store.getBot(id) : null;
  return { bot: bot ? { ...bot, main: true as const } : null };
}

export function setMainBot(store: GuildStore, botId: string) {
  const bot = store.setMainBot(botId);
  return { ...bot, main: true as const };
}

function existingSkillForHost(store: GuildStore, host: HostSkill) {
  const skills = store.listLibrary("skills");
  const slug = host.slug.toLowerCase();
  const name = host.name.toLowerCase();
  return (
    skills.find((item) => item.slug.toLowerCase() === slug) ||
    skills.find((item) => item.name.toLowerCase() === name) ||
    null
  );
}

/** Guild UUIDs, or `host:codex:…` ids from the bar picker. Host ids import once. */
export function resolveStaffSkillIds(
  store: GuildStore,
  skillIds: string[],
  hosts?: HostSkill[],
): string[] {
  const hostList = hosts ?? listHostSkills();
  const byId = new Map(hostList.map((item) => [item.id, item]));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of skillIds) {
    const id = String(raw || "").trim();
    if (!id) continue;
    let guildId: string;
    if (id.startsWith("host:")) {
      const host = byId.get(id);
      if (!host) throw new StoreError(400, `skillId does not exist: ${id}`);
      const existing = existingSkillForHost(store, host);
      guildId = existing
        ? existing.id
        : store.createLibrary("skills", {
            name: host.name,
            body: host.body,
            description: host.description,
            slug: host.slug,
            tags: host.tags,
          }).id;
    } else {
      if (!store.getLibrary("skills", id)) {
        throw new StoreError(400, `skillId does not exist: ${id}`);
      }
      guildId = id;
    }
    if (seen.has(guildId)) continue;
    seen.add(guildId);
    out.push(guildId);
  }
  return out;
}

export function createBot(
  store: GuildStore,
  input: {
    name: string;
    handle: string;
    oneLiner?: string;
    soulId?: string;
    agentTemplateId?: string;
    defaultPositionId?: string;
    soul?: MarkdownDraft;
    agent?: MarkdownDraft;
    position?: MarkdownDraft;
    skillIds?: string[];
    skillId?: string;
  },
  hosts?: HostSkill[],
) {
  const raw = input.skillIds?.length
    ? input.skillIds
    : input.skillId
      ? [input.skillId]
      : [];
  return store.createBot({
    name: input.name,
    handle: input.handle,
    oneLiner: input.oneLiner,
    soulId: input.soulId,
    agentTemplateId: input.agentTemplateId,
    defaultPositionId: input.defaultPositionId,
    soul: input.soul,
    agent: input.agent,
    position: input.position,
    skillIds: resolveStaffSkillIds(store, raw, hosts),
  });
}

export function getBotDetail(store: GuildStore, id: string) {
  return { ...store.botDetail(id), main: store.isMainBot(id) };
}

export function updateBot(
  store: GuildStore,
  id: string,
  input: {
    name?: string;
    handle?: string;
    oneLiner?: string;
    portrait?: string | null;
    skillIds?: string[];
    soul?: MarkdownDraft;
    agent?: MarkdownDraft;
    position?: MarkdownDraft;
    model?: ModelRef | null;
  },
  hosts?: HostSkill[],
) {
  const skillIds = input.skillIds
    ? resolveStaffSkillIds(store, input.skillIds, hosts)
    : undefined;
  return store.updateBot(id, { ...input, skillIds });
}

export function deleteBot(store: GuildStore, id: string) {
  return store.deleteBot(id);
}

const LOOK_HAIR = [
  "jet-black short crop",
  "jet-black long straight hair",
  "copper-red bob with blunt bangs",
  "copper-red messy spikes",
  "indigo long waves",
  "indigo pixie cut",
  "honey-blonde high ponytail",
  "honey-blonde bowl cut",
  "hot-pink messy spikes",
  "hot-pink bob",
  "ash-white curly volume",
  "ash-white long hair",
  "teal-tinted undercut",
  "teal high ponytail",
  "deep-burgundy twin braids",
  "deep-burgundy shag",
];
const LOOK_CLOTH = [
  "sunflower-yellow collared shirt",
  "cobalt hooded jacket",
  "rose cardigan over a cream tee",
  "forest-green knit turtleneck",
  "ivory blouse with a coral scarf",
  "charcoal work vest over a rust tee",
  "lilac haori",
  "orange windbreaker",
  "white lab coat over a black tee",
  "crimson bomber jacket",
  "mint sailor collar",
  "navy peacoat",
  "gold-trimmed teal capelet",
  "checkered red-and-black shirt",
  "pale-blue denim jacket",
  "magenta track jacket",
];
const LOOK_EXTRA = [
  "round wire glasses",
  "small gold hoop earrings",
  "over-ear headphones around the neck",
  "a paintbrush tucked behind one ear",
  "a red hair clip",
  "a thin black choker",
  "a knitted ear warmer",
  "no extra accessories",
];
const LOOK_SKIN = [
  "fair peach human skin",
  "warm tan human skin",
  "light brown human skin",
  "deep brown human skin",
  "golden beige human skin",
];
const LOOK_FACE = [
  "round cheerful face with wide-set eyes",
  "sharp jaw and narrow eyes",
  "soft oval face with thick brows",
  "heart-shaped face and a small nose",
  "square face with a bright closed-mouth smile",
];
const LOOK_RACE = [
  {
    id: "human" as const,
    label: "human",
    prompt:
      "human. Ordinary rounded human ears, fully human anatomy, no fantasy ears.",
  },
  {
    id: "dwarf" as const,
    label: "dwarf",
    prompt:
      "young dwarf. Stout neck, broader cheekbones, a slightly larger nose, thick brows, rounded ears, youthful (not elderly, not bald).",
  },
  {
    id: "elf" as const,
    label: "elf",
    prompt:
      "young elf. Long pointed ears clearly visible, fine features, almond eyes, still youthful.",
  },
  {
    id: "demihuman" as const,
    label: "demihuman",
    prompt:
      "demihuman who is 90% human: a human face and bust with only one subtle tell (tiny pointed ear tips, faint whisker marks, or slightly elongated canines). Not a full animal-person, not a mascot, not extra limbs.",
  },
];

function lookSeed(key: string): number {
  let n = 2166136261;
  for (const ch of key) {
    n ^= ch.charCodeAt(0);
    n = Math.imul(n, 16777619);
  }
  return n >>> 0;
}

export function lookTraits(bot: { name: string; handle: string }): {
  hair: string;
  cloth: string;
  extra: string;
  skin: string;
  face: string;
  race: (typeof LOOK_RACE)[number];
} {
  const n = lookSeed(bot.handle || bot.name || "bot");
  return {
    hair: LOOK_HAIR[n % LOOK_HAIR.length],
    cloth: LOOK_CLOTH[(n >>> 4) % LOOK_CLOTH.length],
    extra: LOOK_EXTRA[(n >>> 8) % LOOK_EXTRA.length],
    skin: LOOK_SKIN[(n >>> 12) % LOOK_SKIN.length],
    face: LOOK_FACE[(n >>> 16) % LOOK_FACE.length],
    race: LOOK_RACE[(n >>> 20) % LOOK_RACE.length],
  };
}

export function lookPrompt(bot: {
  name: string;
  handle: string;
  oneLiner?: string;
}): string {
  const role = bot.oneLiner?.trim() || "keeps a seat in the guild tavern";
  const look = lookTraits(bot);
  return [
    `SNES 16-bit pixel-art bust portrait of ${bot.name} (@${bot.handle}), a unique ${look.race.label} guild adventurer.`,
    `Race (mandatory): ${look.race.prompt}`,
    `Mandatory look: ${look.skin}, ${look.face}, ${look.hair}, wearing a ${look.cloth}, ${look.extra}.`,
    `They ${role}.`,
    "Hair color, outfit, and race are locked; do not default to brown hair or a beige coat.",
    "Natural skin tones only, never green, gray, or monster skin.",
    "Head and shoulders only, facing the camera, chunky 16-bit pixels, limited tavern palette, cream pixel outline.",
    "Animal Crossing crossed with Earthbound, youthful SNES NPC.",
    "Opaque cream or tavern-wood background, no black void, no white photo studio, no checkerboard, no transparency.",
    "Close-up character headshot, no full body, no legs, no floor, no scenery, no photorealism, no 3D render, no text, no watermark.",
  ].join(" ");
}

export async function generateBotLook(
  store: GuildStore,
  id: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const bot = store.getBot(id);
  if (!bot) throw new StoreError(404, "bot not found");
  const { generateImage } = await import("../image-gen.ts");
  const result = await generateImage({
    prompt: lookPrompt(bot),
    aspectRatio: "1:1",
    dataDir: store.dataDir,
    env,
  });
  if (result.isError || !result.publicPath) {
    throw new StoreError(502, result.text);
  }
  return store.updateBot(id, { portrait: result.publicPath });
}

export async function pickBotSkills(
  store: GuildStore,
  input: SkillPickInput,
  env: NodeJS.ProcessEnv = process.env,
) {
  return pickSkills(input, env, store.dataDir);
}
