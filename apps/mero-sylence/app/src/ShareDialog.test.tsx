import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShareDialog } from "./ShareDialog";
import { decodeExcerpt, MAX_LINES, type SourceLine } from "./lib/share";

afterEach(cleanup);

const meeting = { title: "Design crit", startedAt: "1764763200000", platform: "teams" };
const lines: SourceLine[] = [
  { startMs: 0, text: "Let's look at the new header.", label: "you" },
  { startMs: 12_000, text: "The coral works in dark mode too.", label: "n:eve" },
];
const names: Record<string, string> = { you: "John", "n:eve": "Eve" };

function setup(from = lines) {
  const onClose = vi.fn();
  render(
    <ShareDialog
      open
      meeting={meeting}
      lines={from}
      nameOf={(l) => names[l] ?? l}
      colorOf={(l) => (l === "you" ? 0 : 1)}
      onClose={onClose}
      origin="https://sylence.example.com"
      base="/0.0.7/"
    />,
  );
  return { onClose, dialog: screen.getByTestId("share-dialog") };
}

async function createLink(): Promise<string> {
  const create = await screen.findByRole("button", { name: /Create link/ });
  await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(create);
  const input = (await screen.findByTestId("share-link")) as HTMLInputElement;
  return input.value;
}

const payloadOf = (link: string) => {
  const prefix = "https://sylence.example.com/0.0.7/#/s/";
  expect(link.startsWith(prefix)).toBe(true);
  return link.slice(prefix.length);
};

describe("the share dialog", () => {
  it("previews the lines and makes a link to this page's release with the excerpt in the fragment", async () => {
    const { dialog } = setup();
    expect(within(dialog).getByRole("heading", { name: "Share 2 lines" })).toBeTruthy();
    const preview = within(dialog).getByRole("region", { name: "Preview of the shared page" });
    expect(within(preview).getByText("Design crit")).toBeTruthy();
    expect(within(preview).getByText("John")).toBeTruthy();
    expect(within(preview).getByText("0:12")).toBeTruthy();
    expect(within(preview).getByRole("img", { name: "Microsoft Teams" })).toBeTruthy();
    const excerpt = await decodeExcerpt(payloadOf(await createLink()));
    expect(excerpt.title).toBe("Design crit");
    expect(excerpt.platform).toBe("teams");
    expect(excerpt.speakers.map((s) => s.name)).toEqual(["John", "Eve"]);
    expect(excerpt.lines.map((l) => l.t)).toEqual([0, 12_000]);
    expect(screen.getByRole("button", { name: /Copy link/ })).toBeTruthy();
  });

  it("changes what is shared, preview and link, with the include switches", async () => {
    const { dialog } = setup();
    for (const name of ["Speaker names", "Meeting title and date", "Timestamps", "Call platform"]) {
      const box = within(dialog).getByRole("checkbox", { name }) as HTMLInputElement;
      expect(box.checked).toBe(true);
      fireEvent.click(box);
    }
    const preview = within(dialog).getByRole("region", { name: "Preview of the shared page" });
    expect(within(preview).queryByText("John")).toBeNull();
    expect(within(preview).getByText("Speaker 1")).toBeTruthy();
    expect(within(preview).queryByText("Design crit")).toBeNull();
    expect(within(preview).queryByText("0:12")).toBeNull();
    const excerpt = await decodeExcerpt(payloadOf(await createLink()));
    expect(excerpt).toEqual({
      v: 1,
      speakers: [{ color: 0 }, { color: 1 }],
      lines: [
        { s: 0, x: "Let's look at the new header." },
        { s: 1, x: "The coral works in dark mode too." },
      ],
    });
  });

  it("copies the link and the plain text", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    fireEvent.click(screen.getByRole("button", { name: /Copy as text/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("[0:12] Eve: The coral works in dark mode too.")));
    const link = await createLink();
    fireEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(link));
  });

  it("says when the selection is too long for a link", async () => {
    const many = Array.from({ length: MAX_LINES + 5 }, (_, i) => ({ startMs: i * 1000, text: `Line ${i}`, label: "you" }));
    setup(many);
    expect((await screen.findByTestId("share-too-long")).textContent).toMatch(/at most 200 lines/);
    expect((screen.getByRole("button", { name: /Create link/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("closes on Escape and Cancel", () => {
    const { onClose, dialog } = setup();
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
