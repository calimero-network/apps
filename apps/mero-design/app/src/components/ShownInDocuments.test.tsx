// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const showToast = vi.hoisted(() => vi.fn());
vi.mock("../contexts/ToastContext", () => ({ useToast: () => ({ showToast }) }));

import ShownInDocuments from "./ShownInDocuments";

const TICKET = "0f".repeat(24);
const writeText = vi.fn();
const props = {
  board: "board-1",
  me: "me",
  owned: false,
  nothing: false,
  nameOf: () => "Bob",
  embeds: [],
  stop: vi.fn(),
  links: [{ id: "a", by: "me", at: "1" }, { id: "b", by: "bob", at: "1" }],
  makeLink: vi.fn(),
  revokeLink: vi.fn(),
};

beforeEach(() => {
  props.makeLink.mockResolvedValue(TICKET);
  props.revokeLink.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ShownInDocuments", () => {
  it("copies a link to the board that a document can show, and says who then sees it", async () => {
    render(<ShownInDocuments {...props} />);
    const copy = screen.getByTestId("copy-embed-link");
    expect(copy).toHaveTextContent("everyone who can open that document sees it");
    fireEvent.click(copy);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining("Link copied"), "success"));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/boards/board-1#show-ticket=${TICKET}`);
  });

  it("offers to revoke my own link, and anyone's to the board's owner", () => {
    const { rerender } = render(<ShownInDocuments {...props} />);
    expect(screen.getAllByTestId("revoke-embed-link")).toHaveLength(1);
    rerender(<ShownInDocuments {...props} owned />);
    fireEvent.click(screen.getByText("Revoke the link of Bob"));
    expect(props.revokeLink).toHaveBeenCalledWith("b");
  });

  it("copies nothing of an empty board, and shows why a copy failed", async () => {
    const { rerender } = render(<ShownInDocuments {...props} nothing />);
    expect(screen.getByTestId("copy-embed-link")).toBeDisabled();
    props.makeLink.mockRejectedValue(new Error("view-only"));
    rerender(<ShownInDocuments {...props} />);
    fireEvent.click(screen.getByTestId("copy-embed-link"));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining("view-only"), "error"));
    expect(writeText).not.toHaveBeenCalled();
  });
});
