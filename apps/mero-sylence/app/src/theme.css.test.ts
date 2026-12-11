import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(__dirname, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The custom properties of the first block opened by `opener` (matched literally), name → value. */
function vars(css: string, opener: string): Map<string, string> {
  const at = css.indexOf(opener);
  if (at < 0) throw new Error(`no block ${opener}`);
  const start = css.indexOf("{", at + opener.length - 1) + 1;
  let depth = 1;
  let end = start;
  while (depth && end < css.length) {
    if (css[end] === "{") depth++;
    else if (css[end] === "}") depth--;
    end++;
  }
  const body = css.slice(start, end - 1);
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.replace(/\s+/g, " ").trim());
  return out;
}

const LIGHT = ":root {";
const DARK = ':root[data-theme="dark"] {';
const OS_DARK = ':root:not([data-theme="light"]) {';

describe("theme tokens", () => {
  const index = read("index.css");

  it("define the chart and danger-text tokens in light, dark and OS-dark", () => {
    const tokens = ["--on-danger", "--chart-grid", "--chart-track", "--chart-pace", "--chart-pos", "--chart-curious", "--chart-neg"];
    for (const block of [LIGHT, DARK, OS_DARK]) {
      const v = vars(index, block);
      for (const t of tokens) expect(v.get(t), `${t} in ${block}`).toBeTruthy();
    }
    // Dark steps are their own, not the light values carried over.
    expect(vars(index, DARK).get("--on-danger")).not.toBe(vars(index, LIGHT).get("--on-danger"));
  });

  it("keep the dark and OS-dark blocks identical, file by file", () => {
    for (const [file, scope] of [
      ["index.css", ""],
      ["playback.css", ""],
      ["people.css", " .people-card"],
    ] as const) {
      const css = read(file);
      const dark = vars(css, `:root[data-theme="dark"]${scope} {`);
      const os = vars(css, `:root:not([data-theme="light"])${scope} {`);
      expect(dark.size, file).toBeGreaterThan(0);
      expect(Object.fromEntries(os), file).toEqual(Object.fromEntries(dark));
    }
  });

  it("override every light colour token that the dark theme needs", () => {
    const light = vars(index, LIGHT);
    const dark = vars(index, DARK);
    // Raw colours set in light must be re-stepped for dark, except the brand marks kept on purpose.
    const keep = new Set(["--coral", "--rec"]);
    for (const [name, value] of light) {
      if (keep.has(name) || !/^#[0-9a-f]{3,8}$/i.test(value)) continue;
      expect(dark.has(name), `${name} has a dark value`).toBe(true);
    }
  });
});

describe("the meeting page's own styles", () => {
  it("take every colour from tokens", () => {
    for (const file of ["meeting.css", "charts.css"]) {
      const css = read(file);
      expect(css, file).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\b(white|black)\b(?!-)/i);
    }
  });

  it("tint avatars instead of white text on a solid speaker colour", () => {
    for (const [file, sel] of [
      ["meeting.css", ".speaker-face {"],
      ["people.css", ".person-avatar {"],
      ["shell.css", ".who-avatar {"],
    ] as const) {
      const css = read(file);
      const at = css.indexOf(sel);
      const body = css.slice(at, css.indexOf("}", at));
      expect(body, file).not.toMatch(/color:\s*#fff/);
      expect(body, file).toMatch(/color: color-mix\(in srgb, var\(--[\w-]+, var\(--spk-7\)\) 55%, var\(--text\)\)/);
    }
  });
});
