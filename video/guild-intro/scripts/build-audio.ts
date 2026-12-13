import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type SfxCueSpec = {
  name: string;
  offsetSec: number;
  volume?: number;
};

type LocaleSection = {
  kicker: string;
  title: string;
  subtitle: string;
  lines: string[];
};

type SceneSpec = {
  id: string;
  slug: string;
  sfx: SfxCueSpec[];
  en: LocaleSection;
  "zh-CN": LocaleSection;
};

type NarrationDoc = {
  targetDurationSec: number;
  interLinePauseSec: number;
  sceneTailPauseSec: number;
  scenes: SceneSpec[];
};

type LocaleKey = "en" | "zh-CN";

const VOICE_FOR_LOCALE: Record<LocaleKey, string> = {
  en: "en-US-EmmaMultilingualNeural",
  "zh-CN": "zh-CN-XiaoxiaoNeural",
};

const RATE_FOR_LOCALE: Record<LocaleKey, string> = {
  en: "+8%",
  "zh-CN": "+26%",
};

const SLUG_FOR_LOCALE: Record<LocaleKey, string> = {
  en: "en",
  "zh-CN": "zh-cn",
};

function resolveSfxDir(): string {
  const fromEnv = process.env.HYPERFRAMES_SFX_DIR;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const npxRoot = join(homedir(), ".npm", "_npx");
  if (existsSync(npxRoot)) {
    for (const entry of readdirSync(npxRoot)) {
      const candidate = join(
        npxRoot,
        entry,
        "node_modules",
        "hyperframes",
        "dist",
        "skills",
        "media-use",
        "audio",
        "assets",
        "sfx",
      );
      if (existsSync(candidate)) return candidate;
    }
  }
  return join(homedir(), ".agents", "skills", "hyperframes-media", "assets", "sfx");
}

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, "..");
const SFX_LIBRARY_DIR = resolveSfxDir();
const NARRATION_PATH = join(HERE, "narration.json");

function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true });
}

function ffprobeDuration(filePath: string): number {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ],
    { encoding: "utf8" },
  ).trim();
  const parsed = Number.parseFloat(out);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid duration from ffprobe for ${filePath}: ${out}`);
  }
  return parsed;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

async function synthesizeLineToFile(
  text: string,
  voice: string,
  rate: string,
  outPath: string,
): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      execFileSync(
        "uvx",
        [
          "edge-tts",
          "--voice",
          voice,
          `--rate=${rate}`,
          "--text",
          text,
          "--write-media",
          outPath,
        ],
        { stdio: "pipe" },
      );
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, attempt * 600));
    }
  }
  throw lastErr;
}

async function buildLocaleAudio(doc: NarrationDoc, locale: LocaleKey) {
  const slug = SLUG_FOR_LOCALE[locale];
  const voice = VOICE_FOR_LOCALE[locale];
  const rate = RATE_FOR_LOCALE[locale];
  const audioDir = join(PROJECT_ROOT, "assets", "audio");
  const linesDir = join(audioDir, "lines", slug);
  const sfxOutDir = join(audioDir, "sfx");
  ensureDir(linesDir);
  ensureDir(sfxOutDir);

  let cursor = 0.55; // clean 0.55s breath before first spoken word
  const timelineScenes: Array<{
    id: string;
    slug: string;
    startSec: number;
    endSec: number;
    durationSec: number;
    kicker: string;
    title: string;
    subtitle: string;
    lines: Array<{
      id: string;
      text: string;
      file: string;
      startSec: number;
      endSec: number;
      durationSec: number;
    }>;
  }> = [];
  const allSfx: Array<{
    name: string;
    file: string;
    startSec: number;
    volume: number;
  }> = [];
  const concatLines: Array<{
    file: string;
    delayMs: number;
  }> = [];

  for (const scene of doc.scenes) {
    const loc = scene[locale];
    const sceneStart = timelineScenes.length === 0 ? 0 : cursor;
    let lineCursor = timelineScenes.length === 0 ? cursor : cursor + 0.35;

    for (const cue of scene.sfx) {
      const srcPath = join(SFX_LIBRARY_DIR, `${cue.name}.mp3`);
      if (!existsSync(srcPath)) {
        throw new Error(`Missing bundled SFX file: ${srcPath}`);
      }
      const destPath = join(sfxOutDir, `${cue.name}.mp3`);
      if (!existsSync(destPath)) {
        copyFileSync(srcPath, destPath);
      }
      allSfx.push({
        name: cue.name,
        file: destPath,
        startSec: round3(sceneStart + cue.offsetSec),
        volume: cue.volume ?? 0.3,
      });
    }

    const sceneLines: typeof timelineScenes[number]["lines"] = [];
    for (let i = 0; i < loc.lines.length; i++) {
      const text = loc.lines[i];
      const lineId = `${scene.id}-l${i + 1}`;
      const lineFile = join(linesDir, `${lineId}.mp3`);
      if (!existsSync(lineFile)) {
        process.stdout.write(`[${slug}] TTS ${lineId}: ${text.slice(0, 40)}...\n`);
        await synthesizeLineToFile(text, voice, rate, lineFile);
      }
      const dur = ffprobeDuration(lineFile);
      const lineStart = round3(lineCursor);
      const lineEnd = round3(lineStart + dur);
      sceneLines.push({
        id: lineId,
        text,
        file: lineFile,
        startSec: lineStart,
        endSec: lineEnd,
        durationSec: round3(dur),
      });
      concatLines.push({
        file: lineFile,
        delayMs: Math.round(lineStart * 1000),
      });
      lineCursor = lineEnd + doc.interLinePauseSec;
    }

    const sceneEnd = round3(lineCursor - doc.interLinePauseSec + doc.sceneTailPauseSec);
    timelineScenes.push({
      id: scene.id,
      slug: scene.slug,
      startSec: round3(sceneStart),
      endSec: sceneEnd,
      durationSec: round3(sceneEnd - sceneStart),
      kicker: loc.kicker,
      title: loc.title,
      subtitle: loc.subtitle,
      lines: sceneLines,
    });
    cursor = sceneEnd;
  }

  // Add subtle 1.4s outro pad so last chime & emblem hold cleanly
  const totalDurationSec = round3(cursor + 1.4);
  timelineScenes[timelineScenes.length - 1].endSec = totalDurationSec;
  timelineScenes[timelineScenes.length - 1].durationSec = round3(
    totalDurationSec - timelineScenes[timelineScenes.length - 1].startSec,
  );

  // Mix all voice lines + SFX into stereo 48kHz AAC M4A via ffmpeg filter_complex
  const inputs: string[] = [];
  const filterParts: string[] = [];
  const mixLabels: string[] = [];
  let idx = 0;

  for (const item of concatLines) {
    inputs.push("-i", item.file);
    const label = `v${idx}`;
    filterParts.push(
      `[${idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${item.delayMs}|${item.delayMs},volume=1.0[${label}]`,
    );
    mixLabels.push(`[${label}]`);
    idx++;
  }

  for (const sfx of allSfx) {
    inputs.push("-i", sfx.file);
    const label = `s${idx}`;
    const delayMs = Math.round(sfx.startSec * 1000);
    filterParts.push(
      `[${idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${sfx.volume.toFixed(2)}[${label}]`,
    );
    mixLabels.push(`[${label}]`);
    idx++;
  }

  // Silence base track for exact totalDurationSec so amix outputs deterministic length
  const silenceLabel = "base";
  filterParts.push(
    `anullsrc=r=48000:cl=stereo,atrim=duration=${totalDurationSec.toFixed(3)}[${silenceLabel}]`,
  );
  mixLabels.unshift(`[${silenceLabel}]`);

  filterParts.push(
    `${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[out]`,
  );

  const outM4a = join(audioDir, `mix-${slug}.m4a`);
  const filterGraph = filterParts.join(";\n");

  execFileSync(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      filterGraph,
      "-map",
      "[out]",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      outM4a,
    ],
    { stdio: "inherit" },
  );

  const measuredTotal = ffprobeDuration(outM4a);
  const timeline = {
    locale,
    slug,
    voice,
    totalDurationSec: round3(measuredTotal),
    targetDurationSec: doc.targetDurationSec,
    audioFile: outM4a,
    scenes: timelineScenes,
  };
  const timelinePath = join(audioDir, `timeline-${slug}.json`);
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`, "utf8");
  console.log(
    `[OK] ${slug}: ${timelineScenes.length} scenes, ${concatLines.length} lines, ${measuredTotal.toFixed(2)}s -> ${outM4a}`,
  );
}

async function main() {
  const doc = JSON.parse(readFileSync(NARRATION_PATH, "utf8")) as NarrationDoc;
  await buildLocaleAudio(doc, "zh-CN");
  await buildLocaleAudio(doc, "en");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
