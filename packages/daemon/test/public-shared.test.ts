import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);

const format = require("../src/public/shared/format.js") as {
  COLORS: string[];
  SEAT_HUE: Record<string, string>;
  hue: (key: string) => string;
  initials: (name: string) => string;
  portraitUrl: (bot: { portrait?: string } | null | undefined) => string;
  avatarFace: (bot: { portrait?: string; name?: string; handle?: string } | null | undefined) => string;
  escapeHtml: (value: unknown) => string;
  firstLine: (text: string) => string;
  skillInstructions: (output: string) => string;
  visibleAssistantText: (text: string) => string;
  previewLine: (text: string, opts?: { stripMarkdown?: boolean; limit?: number }) => string;
  formatCount: (n: unknown) => string;
  formatDuration: (ms: unknown) => string;
  formatUsd: (n: unknown) => string;
  relTime: (iso: string, translate: (key: string, vars?: Record<string, unknown>) => string) => string;
};

const mention = require("../src/public/shared/mention.js") as {
  mentionScanText: (text: string) => string;
  mentionedBotIds: (text: string, bots: Array<{ id: string; handle: string }>) => string[];
  deferredHandles: (text: string) => string[];
  summonedBotIds: (
    text: string,
    bots: Array<{ id: string; handle: string }>,
    scopeIds: string[],
    opts?: { fallbackLimit?: number },
  ) => string[];
};

const live = require("../src/public/shared/live.js") as {
  roomLiveRows: (
    serverLive: Array<{ kind: string; id: string; botId?: string }>,
    kind: string,
    id: string,
  ) => Array<{ kind: string; id: string; botId?: string }>;
  liveTurnsFrom: (body: unknown) => Array<{
    botId: string;
    thinking: string;
    steps: unknown[];
    startedAt: string;
    paused: boolean;
    grant: string;
    messageId: string;
    draft: string;
  }>;
  parseExitCode: (output: string) => string;
  stripExitMarker: (output: string) => string;
  toolTitle: (name: string, translate: (key: string) => string) => string;
};

test("shared/format locks five seat hues and formats avatars, text, usage, and relTime", () => {
  assert.deepEqual(format.COLORS, ["#7c6af7", "#5b8def", "#2ea887", "#e07a3d", "#d4537e"]);
  assert.equal(format.hue("infra"), "#5b8def");
  assert.equal(format.hue("pm"), "#2ea887");
  assert.equal(format.hue("rd"), "#e07a3d");
  assert.equal(format.hue("design"), "#7c6af7");
  assert.equal(format.hue("marketing"), "#d4537e");
  assert.ok(format.COLORS.includes(format.hue("custom-seat")));

  assert.equal(format.initials("Alice Bob"), "AB");
  assert.equal(format.initials("公會會長"), "公");
  assert.equal(format.portraitUrl({ portrait: "/generated/a.png" }), "/generated/a.png");
  assert.equal(format.portraitUrl({ portrait: "https://evil.test/x.png" }), "");
  assert.match(format.avatarFace({ name: "RD Seat" }), /^RS$/);
  assert.equal(format.escapeHtml(`<a href="'x'">&`), "&lt;a href=&quot;&#39;x&#39;&quot;&gt;&amp;");

  assert.equal(
    format.visibleAssistantText("<system-reminder>hide</system-reminder>\n\nHello<available_skills>x</available_skills>"),
    "Hello",
  );
  assert.equal(format.previewLine("## Hello **world**\nsecond line", { stripMarkdown: true, limit: 18 }), "Hello world second");
  assert.equal(format.formatCount(1200), (1200).toLocaleString());
  assert.equal(format.formatDuration(450), "<1s");
  assert.equal(format.formatUsd(0.004), "$0.0040");
  assert.equal(format.relTime("", (k) => k), "noActivity");
  assert.equal(format.relTime(new Date().toISOString(), (k) => k), "justNow");
});

test("shared/mention parses mentions outside code and honors deferred handles + scope", () => {
  const bots = [
    { id: "bot-pm", handle: "pm" },
    { id: "bot-rd", handle: "rd" },
    { id: "bot-design", handle: "design" },
  ];
  assert.deepEqual(
    mention.mentionedBotIds("@pm check `@design` ```\n@rd\n```", bots),
    ["bot-pm"],
  );
  assert.deepEqual(mention.deferredHandles("先讓 @pm 評估，完成後才由 @rd 實作"), ["rd"]);
  assert.deepEqual(
    mention.summonedBotIds("@pm 請開始，完成後再由 @rd 處理", bots, ["bot-pm", "bot-rd"]),
    ["bot-pm"],
  );
  assert.deepEqual(
    mention.summonedBotIds("找 @pm 或 @rd 幫忙", bots, ["bot-pm", "bot-rd"], { fallbackLimit: 1 }),
    ["bot-pm"],
  );
});

test("shared/live filters room live rows, normalizes turns, and strips tool exit markers", () => {
  const rows = [
    { kind: "channel", id: "c1", botId: "b1" },
    { kind: "dm", id: "b2", botId: "b2" },
  ];
  assert.equal(live.roomLiveRows(rows, "channel", "c1").length, 1);
  const turns = live.liveTurnsFrom({
    bots: [
      {
        botId: "b1",
        steps: [1, 2, 3, 4, 5, 6],
        grant: "computer",
        messageId: 42,
        draft: "working...",
      },
    ],
  });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].steps.length, 5);
  assert.equal(turns[0].messageId, "42");
  assert.equal(turns[0].draft, "working...");

  assert.equal(live.parseExitCode("ok\n[exit code: 2]\n"), "2");
  assert.equal(live.stripExitMarker("hello\n[exit code: 0]"), "hello");
  assert.equal(live.toolTitle("run", (k) => `tr:${k}`), "tr:bash");
  assert.equal(live.toolTitle("customTool", (k) => k), "customTool");
});

test("shared/format strips markdown tables, HTML tags, and list prefixes for mobile previews", () => {
  assert.equal(
    format.previewLine("| 項目 | 證據 |\n|---|---|\n- **OK** <div id=\"x\">done</div>", {
      stripMarkdown: true,
      limit: 88,
    }),
    "項目 證據 OK done",
  );
});

test("all modular browser JS scripts parse with zero syntax errors", () => {
  const pub = fileURLToPath(new URL("../src/public/", import.meta.url));
  for (const dir of ["shared", "chat", "pages"]) {
    for (const name of readdirSync(join(pub, dir))) {
      if (!name.endsWith(".js")) continue;
      const src = readFileSync(join(pub, dir, name), "utf8");
      new vm.Script(src, { filename: `${dir}/${name}` });
    }
  }
});
