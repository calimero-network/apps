import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The page as a staging Cloud node serves it: the build defined __EXTENSION_ZIP__
// as the staging release asset (extensionDownload.ts `extensionZipUrl`).
const STAGING_ZIP = "https://github.com/calimero-network/apps/releases/download/sylence-extension/sylence-extension-staging.zip";
vi.mock("./extensionZip", async (load) => {
  const real = await load<typeof import("./extensionZip")>();
  return { ...real, EXTENSION_ZIP: STAGING_ZIP, EXTENSION_ZIP_NAME: real.zipFileName(STAGING_ZIP) };
});

const { InstallPage } = await import("./InstallPage");
const { scenes } = await import("./installTutorialScenes");

afterEach(cleanup);

describe("install page, staging build", () => {
  it("downloads the staging extension and names that file in the steps", () => {
    render(<InstallPage />);
    const link = screen.getByTestId("download-extension") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(STAGING_ZIP);
    expect(link.getAttribute("download")).toBe("sylence-extension-staging.zip");
    expect(screen.getAllByText("sylence-extension-staging.zip").length).toBeGreaterThan(0);
    expect(screen.queryByText("sylence-extension.zip")).toBeNull();
    expect(scenes("chrome")[0]!.caption).toContain("sylence-extension-staging.zip");
  });
});
