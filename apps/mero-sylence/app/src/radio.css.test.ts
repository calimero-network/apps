import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const at = css.search(new RegExp(`(^|\\n)${selector.replace(/[[\]"().:]/g, "\\$&")}\\s*\\{`));
  if (at < 0) throw new Error(`no rule for ${selector}`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return Object.fromEntries(
    body
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(";")
      .map((d) => d.split(":").map((x) => x.trim()))
      .filter(([k, v]) => k && v)
      .map(([k, ...v]) => [k!, v.join(":").replace(/\s+/g, " ")]),
  );
}

describe("radio buttons", () => {
  const css = readFileSync(resolve(__dirname, "index.css"), "utf8");

  it("are drawn as circles that no padding or flex layout can squash", () => {
    const r = rule(css, 'input[type="radio"]');
    expect(r.appearance).toBe("none");
    expect(r["border-radius"]).toBe("50%");
    expect(r.padding).toBe("0");
    expect(r.flex).toBe("none");
    expect(r["box-sizing"]).toBe("border-box");
    expect(r.width).toBe(r.height);
    expect(r["min-width"]).toBe(r.width);
    expect(r["min-height"]).toBe(r.height);
  });

  it("show a dot when checked and a ring on keyboard focus", () => {
    expect(rule(css, 'input[type="radio"]:checked')["box-shadow"]).toMatch(/inset/);
    expect(rule(css, 'input[type="radio"]:focus-visible').outline).toMatch(/2px solid/);
  });
});
