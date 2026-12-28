/**
 * Signing in on an app's own page, where the tab does not go to Hyperfeed (a
 * cluster without it, or one that sent the tab back): the app's dialog is over
 * its front door, so the passkey button can be pressed.
 */
import { expect, test } from "@playwright/test";

import { holdPasskey } from "./browsing.ts";
import { ORIGINS } from "./origins.ts";

const { home: _home, kv: _kv, feed: _feed, ...apps } = ORIGINS;

for (const [app, origin] of Object.entries(apps)) {
  test(`${app} signs in on its own page, with the dialog over the front door`, async ({ page }) => {
    // `#sign-in` has the app ask for the passkey itself. This device holds none, so that
    // fails, and the person is left to press the button.
    await holdPasskey(page);
    await page.goto(`${origin}/${app === "support" ? "login" : ""}#sign-in`);
    await expect(page.getByTestId("hyperfeed-door")).toBeAttached();
    await page.getByTestId("signin-passkey").click({ trial: true, timeout: 6_000 });
  });
}
