import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "mobile.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the `@media (max-width: <px>px)` block. */
function media(px: number): string {
  const at = css.indexOf(`@media (max-width: ${px}px) {`);
  if (at < 0) throw new Error(`no ${px}px block`);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed ${px}px block`);
}

/** The declarations of the rule whose selector is exactly `selector`, inside `block`. */
function rule(block: string, selector: string): Record<string, string> {
  const at = block.search(new RegExp(`(^|[\\n}])\\s*${selector.replace(/[[\]"().:>*+]/g, "\\$&")}\\s*\\{`));
  if (at < 0) throw new Error(`no rule for ${selector}`);
  const open = block.indexOf("{", at + 1);
  const body = block.slice(open + 1, block.indexOf("}", open));
  return Object.fromEntries(
    body
      .split(";")
      .map((d) => d.split(":").map((x) => x.trim()))
      .filter(([k, v]) => k && v)
      .map(([k, ...v]) => [k!, v.join(":")]),
  );
}

describe("mobile.css", () => {
  it("is imported after index.css, so it wins over the desktop rules", () => {
    const boot = readFileSync(resolve(__dirname, "boot.tsx"), "utf8");
    const index = boot.indexOf('import "./index.css";');
    expect(index).toBeGreaterThan(-1);
    expect(boot.indexOf('import "./mobile.css";')).toBeGreaterThan(index);
  });

  it("makes icon-only buttons at least 40px on phones", () => {
    const phone = media(560);
    expect(rule(phone, ":root .icon-btn")).toMatchObject({ "min-width": "40px", "min-height": "40px" });
    expect(rule(phone, ":root .menu-button")).toMatchObject({ width: "40px", "min-width": "40px", height: "40px" });
  });

  it("wraps the rows that would run past a 375px screen", () => {
    const phone = media(560);
    expect(rule(phone, ".open-actions-head")["flex-wrap"]).toBe("wrap");
    expect(rule(phone, ".lens-progress-row")["flex-wrap"]).toBe("wrap");
    expect(rule(phone, ".lens-progress-row > span")["text-overflow"]).toBe("ellipsis");
    expect(rule(phone, ".ws-grid")["grid-template-columns"]).toContain("minmax(min(280px, 100%), 1fr)");
    expect(rule(media(480), ".confirm-actions")["flex-wrap"]).toBe("wrap");
  });

  it("clips the sliding view sideways, so it never widens the page", () => {
    expect(rule(css, ".app-frame")["overflow-x"]).toBe("clip");
  });

  it("hides the brand name on the narrowest screens", () => {
    expect(rule(media(400), ".brand-name").display).toBe("none");
  });
});
