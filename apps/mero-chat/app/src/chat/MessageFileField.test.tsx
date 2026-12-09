import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("./ShareControls", () => ({
  default: () => <div>share controls</div>,
}));

import MessageFileField from "./MessageFileField";

const file = {
  blobId: "ab".repeat(32),
  name: "a.pdf",
  type: "application/pdf",
  size: 4,
};

afterEach(cleanup);

describe("MessageFileField sharing", () => {
  it("offers share controls on a sent file", () => {
    render(
      <MessageFileField file={file} contextId="app-1" onDownload={() => {}} />,
    );
    expect(screen.getByText("share controls")).toBeInTheDocument();
  });

  it("offers none on a file still being composed", () => {
    render(
      <MessageFileField file={file} contextId="app-1" onRemove={() => {}} />,
    );
    expect(screen.queryByText("share controls")).toBeNull();
  });

  it("offers none without the conversation", () => {
    render(<MessageFileField file={file} onDownload={() => {}} />);
    expect(screen.queryByText("share controls")).toBeNull();
  });
});
