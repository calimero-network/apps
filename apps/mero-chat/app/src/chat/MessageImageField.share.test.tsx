import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ downloadBlob: vi.fn() }));
vi.mock("../api/meroJsClient", () => h);
vi.mock("./ShareControls", () => ({
  default: () => <div>share controls</div>,
}));

import MessageImageField from "./MessageImageField";

const ID = "ab".repeat(32);
const file = { blobId: ID, name: "a.png", type: "image/png", size: 3 };

beforeEach(() => {
  vi.useFakeTimers();
  h.downloadBlob.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:img");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const mount = (
  props: Partial<React.ComponentProps<typeof MessageImageField>> = {},
) =>
  render(
    <MessageImageField
      file={file}
      contextId="app-1"
      containerSize={80}
      isInput={false}
      {...props}
    />,
  );

describe("MessageImageField sharing", () => {
  beforeEach(() => h.downloadBlob.mockResolvedValue(new Blob(["x"])));

  it("offers share controls on a sent image", async () => {
    mount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("share controls")).toBeInTheDocument();
  });

  it("offers none on an image still being composed", async () => {
    mount({ isInput: true, previewUrl: "blob:p" });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByText("share controls")).toBeNull();
  });
});
