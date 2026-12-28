import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_URL } from "./appUrl";
import { Site } from "./Site";

const at = (path: string) => {
  window.history.replaceState(null, "", path);
  render(<Site />);
};

describe("Hyperfeed's site", () => {
  afterEach(cleanup);

  it("opens the app on its own address, and signs nobody in itself", () => {
    at("/");
    const open = screen.getAllByRole("link", { name: "Open your feed" });
    expect(open.length).toBeGreaterThan(0);
    for (const link of open) expect(link.getAttribute("href")).toBe(APP_URL);
    expect(APP_URL).toBe("https://app.hyperfeed.me/");
    expect(screen.queryByTestId("signin-passkey")).toBeNull();
  });

  it("runs the demo with no cluster, and keeps its links on the demo", async () => {
    at("/demo");
    const chat = await screen.findByRole("link", { name: "Chat" }, { timeout: 20_000 });
    expect(chat.getAttribute("href")).toBe("/demo/chat");
  }, 30_000);
});
