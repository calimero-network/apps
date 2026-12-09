import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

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

describe("MessageImageField loading", () => {
  it("gives up on a download that never answers and offers a retry", async () => {
    h.downloadBlob.mockReturnValue(new Promise(() => {}));
    mount();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByText("Failed to load image")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("loads the image on retry", async () => {
    h.downloadBlob.mockReturnValueOnce(new Promise(() => {}));
    mount();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    h.downloadBlob.mockResolvedValueOnce(new Blob(["x"]));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("img")).toHaveAttribute("src", "blob:img");
    expect(h.downloadBlob).toHaveBeenCalledTimes(2);
  });

  it("offers a retry after a failed download too", async () => {
    h.downloadBlob.mockRejectedValue(new Error("404"));
    mount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("does not time out an image that arrives in time", async () => {
    h.downloadBlob.mockResolvedValue(new Blob(["x"]));
    mount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByRole("img")).toBeInTheDocument();
  });
});
