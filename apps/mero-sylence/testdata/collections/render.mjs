#!/usr/bin/env node
// Renders each scenario's calls to MP3 recordings you can upload to Sylence,
// one voice per speaker (macOS `say`), with a short pause between turns.
//
//   node apps/mero-sylence/testdata/collections/render.mjs              # every scenario
//   node apps/mero-sylence/testdata/collections/render.mjs hiring-mixed # one
//
// Writes out/<scenario>/<call id> - <title>.mp3, a matching .txt transcript and
// out/<scenario>/brief.txt with the brief to paste into the collection.
// Needs macOS (`say`) and ffmpeg. Recordings already rendered are kept; delete
// out/ to render again.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");
const only = process.argv[2];
const PAUSE = 0.6; // seconds between turns

if (process.platform !== "darwin") {
  console.error("render.mjs needs macOS: the voices come from `say`.");
  process.exit(1);
}
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  console.error("render.mjs needs ffmpeg (brew install ffmpeg).");
  process.exit(1);
}

const DIR = join(HERE, "scenarios");
const loadAll = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ file: f, scenario: JSON.parse(readFileSync(join(DIR, f), "utf8")) }));

const safe = (s) => s.replace(/[^A-Za-z0-9 ._-]+/g, "").trim();

function briefText(b) {
  return [
    `Role: ${b.role}`,
    `What the role needs: ${b.needs}`,
    `What to look for: ${b.lookFor}`,
    "Questions:",
    ...b.questions.map((q) => `  - ${q}`),
    "Criteria (weight):",
    ...b.criteria.map((c) => `  - ${c.name} (${c.weight})`),
  ].join("\n");
}

for (const { file, scenario: sc } of loadAll()) {
  if (only && sc.id !== only && file !== only) continue;
  const dir = join(OUT, sc.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "brief.txt"), `${sc.collection}\n\n${briefText(sc.brief)}\n`);
  for (const c of sc.calls) {
    const base = join(dir, safe(`${c.id} - ${c.title}`));
    writeFileSync(`${base}.txt`, c.lines.map((l) => `${l.who}: ${l.text}`).join("\n") + "\n");
    if (existsSync(`${base}.mp3`)) {
      console.log(`  kept     ${base}.mp3`);
      continue;
    }
    const tmp = mkdtempSync(join(tmpdir(), "sylence-render-"));
    try {
      const parts = c.lines.map((l, i) => {
        const f = join(tmp, `${String(i).padStart(3, "0")}.aiff`);
        execFileSync("say", ["-v", c.voices[l.who], "-o", f, "--", l.text]);
        return f;
      });
      const silence = join(tmp, "pause.aiff");
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `anullsrc=r=22050:cl=mono`, "-t", String(PAUSE), silence]);
      // Every part to one rate and channel layout, then one after another.
      const inputs = parts.flatMap((f, i) => (i ? [silence, f] : [f]));
      const filter =
        inputs.map((_, i) => `[${i}:a]aresample=22050,aformat=channel_layouts=mono[a${i}]`).join(";") +
        ";" +
        inputs.map((_, i) => `[a${i}]`).join("") +
        `concat=n=${inputs.length}:v=0:a=1[out]`;
      execFileSync("ffmpeg", ["-v", "error", "-y", ...inputs.flatMap((f) => ["-i", f]), "-filter_complex", filter, "-map", "[out]", "-ac", "1", "-b:a", "64k", `${base}.mp3`]);
      console.log(`  rendered ${base}.mp3`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
