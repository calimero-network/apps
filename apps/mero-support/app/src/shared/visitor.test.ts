// The browser's visitor key: kept until the visitor is forgotten, then another one.

import { afterEach, expect, it, vi } from "vitest";

// visitor.js is plain JavaScript, which the widget loads as it is.
type Visitor = { visitorSeed(): string; forgetVisitor(): void; onVisitorChanged(on: () => void): void; ApiError: new (status: number, body: unknown) => Error };
const load = async () => (vi.resetModules(), (await import("./visitor.js" as string)) as Visitor);

afterEach(() => localStorage.clear());

it("keeps one key across pages until it is forgotten", async () => {
  const seed = (await load()).visitorSeed();
  expect(seed).toMatch(/^[0-9a-f]{64}$/);
  const page = await load();
  expect(page.visitorSeed()).toBe(seed);
  page.forgetVisitor();
  const next = (await load()).visitorSeed();
  expect(next).toMatch(/^[0-9a-f]{64}$/);
  expect(next).not.toBe(seed);
});

it("says when another tab forgets or replaces the key, not when one is first made", async () => {
  const on = vi.fn();
  (await load()).onVisitorChanged(on);
  const event = (key: string, oldValue: string | null, newValue: string | null) => window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  event("mero.visitor.seed", null, "aa");
  event("something.else", "aa", "bb");
  expect(on).not.toHaveBeenCalled();
  event("mero.visitor.seed", "aa", null);
  event("mero.visitor.seed", "aa", "bb");
  expect(on).toHaveBeenCalledTimes(2);
});

it("shows a limit in the desk's own words", async () => {
  const { ApiError } = await load();
  expect(new ApiError(422, { details: { code: "LimitReached", fields: { message: "We can't take more files today." } } }).message).toBe("We can't take more files today.");
  expect(new ApiError(422, { details: { code: "Busy" } }).message).toBe("Busy");
});
