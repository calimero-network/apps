import { expect, it, vi } from "vitest";

/** An invite-only cluster takes a new account only with its invite, so the link's token must outlive the page's address. */
it("keeps the sign-up invite a link brought, and takes it off the address", async () => {
  history.replaceState(null, "", "/?invite=tok-1");
  vi.resetModules();
  const { invites } = await import("./session");
  expect(invites.token()).toBe("tok-1");
  expect(location.search).toBe("");
});
