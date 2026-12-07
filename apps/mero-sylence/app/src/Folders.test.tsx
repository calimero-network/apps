import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FolderView } from "./generated/client";
import { AddToFolder, FoldersPage } from "./Folders";
import { fakeWorkspace } from "./test/workspace";
import { Live } from "./test/live";

afterEach(cleanup);

const folderView = (over: Partial<FolderView> = {}): FolderView => ({
  id: "f1",
  name: "Customer calls",
  kind: "plain",
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
  meetings: 2,
  brief: { role: "", needs: "", lookFor: "", questions: [], criteria: [] },
  briefBy: "",
  briefAt: "0",
  canManage: true,
  ...over,
});

describe("the collections page", () => {
  it("starts empty with both kinds offered; an interview review is made and opened", async () => {
    let folders: FolderView[] = [];
    const fake = fakeWorkspace({
      listFolders: () => folders,
      createFolder: (args) => {
        const made = folderView({ id: "f9", name: args.name as string, kind: args.kind as string, meetings: 0 });
        folders = [made];
        return made;
      },
    });
    const onOpen = vi.fn();
    render(<Live workspace={fake.workspace}>{(ws) => <FoldersPage workspace={ws} onOpen={onOpen} />}</Live>);
    expect(await screen.findByText("Keep related calls together")).toBeTruthy();
    fireEvent.click(screen.getByTestId("new-interview-folder"));
    const dialog = await screen.findByTestId("new-folder-dialog");
    expect(within(dialog).getByRole("radio", { name: /Interview review/ })).toHaveProperty("checked", true);
    const create = within(dialog).getByTestId("create-folder");
    expect(create).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByTestId("folder-name"), { target: { value: "  Backend engineer  " } });
    fireEvent.click(create);
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("f9"));
    expect(fake.sent.find((s) => s.method === "createFolder")?.args).toEqual({ name: "Backend engineer", kind: "interview" });
  });

  it("lists each collection with its calls and kind, and opens one", async () => {
    const fake = fakeWorkspace({
      listFolders: () => [folderView(), folderView({ id: "f2", name: "Backend engineer", kind: "interview", meetings: 1 })],
    });
    const onOpen = vi.fn();
    render(<FoldersPage workspace={fake.workspace} onOpen={onOpen} />);
    const cards = await screen.findAllByTestId("folder-card");
    expect(cards.map((c) => c.textContent)).toEqual(["Customer calls2 calls", "Backend engineer1 callInterview review"]);
    fireEvent.click(cards[1]!);
    expect(onOpen).toHaveBeenCalledWith("f2");
    // More can be made from the header.
    fireEvent.click(screen.getByTestId("new-folder"));
    expect(within(await screen.findByTestId("new-folder-dialog")).getByRole("radio", { name: /Keep calls together/ })).toHaveProperty("checked", true);
  });

  it("says why no more can be made at the limit", async () => {
    const fake = fakeWorkspace({ listFolders: () => Array.from({ length: 200 }, (_, i) => folderView({ id: `f${i}`, name: `F${i}` })) });
    render(<FoldersPage workspace={fake.workspace} onOpen={() => undefined} />);
    await screen.findAllByTestId("folder-card");
    const button = screen.getByTestId("new-folder");
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("title")).toMatch(/at most 200/);
  });
});

describe("a call's Collections menu", () => {
  it("ticks the collections the call is in; a click adds or takes it out", async () => {
    let mine = ["f1"];
    const fake = fakeWorkspace({
      listFolders: () => [folderView(), folderView({ id: "f2", name: "Hiring", kind: "interview" })],
      meetingFolders: () => mine,
      addToFolder: (args) => {
        mine = [...mine, args.folderId as string];
        return folderView();
      },
      removeFromFolder: (args) => {
        mine = mine.filter((f) => f !== args.folderId);
        return folderView();
      },
    });
    render(<Live workspace={fake.workspace}>{(ws) => <AddToFolder workspace={ws} meetingId="aa11" />}</Live>);
    // Nothing is read until it opens.
    expect(fake.sent).toEqual([]);
    fireEvent.click(screen.getByTestId("add-to-folder"));
    const hiring = await screen.findByRole("menuitemcheckbox", { name: /Hiring/ });
    expect(screen.getByRole("menuitemcheckbox", { name: /Customer calls/ }).getAttribute("aria-checked")).toBe("true");
    expect(hiring.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(hiring);
    await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: /Hiring/ }).getAttribute("aria-checked")).toBe("true"));
    expect(fake.sent.find((s) => s.method === "addToFolder")?.args).toEqual({ folderId: "f2", meetingId: "aa11" });
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Customer calls/ }));
    await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: /Customer calls/ }).getAttribute("aria-checked")).toBe("false"));
    expect(fake.sent.find((s) => s.method === "removeFromFolder")?.args).toEqual({ folderId: "f1", meetingId: "aa11" });
  });

  it("makes a new collection with the call in it", async () => {
    const fake = fakeWorkspace({
      listFolders: () => [],
      meetingFolders: () => [],
      createFolder: (args) => folderView({ id: "f7", name: args.name as string }),
      addToFolder: () => folderView({ id: "f7" }),
    });
    render(<AddToFolder workspace={fake.workspace} meetingId="aa11" />);
    fireEvent.click(screen.getByTestId("add-to-folder"));
    expect(await screen.findByText("No collections yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /New collection/ }));
    const dialog = await screen.findByTestId("new-folder-dialog");
    fireEvent.change(within(dialog).getByTestId("folder-name"), { target: { value: "Q1" } });
    fireEvent.click(within(dialog).getByTestId("create-folder"));
    await waitFor(() => expect(fake.sent.find((s) => s.method === "addToFolder")?.args).toEqual({ folderId: "f7", meetingId: "aa11" }));
  });

  it("can't add to a full collection", async () => {
    const fake = fakeWorkspace({ listFolders: () => [folderView({ meetings: 100 })], meetingFolders: () => [] });
    render(<AddToFolder workspace={fake.workspace} meetingId="aa11" />);
    fireEvent.click(screen.getByTestId("add-to-folder"));
    const full = await screen.findByRole("menuitemcheckbox", { name: /Customer calls/ });
    expect(full).toHaveProperty("disabled", true);
    expect(full.getAttribute("title")).toMatch(/at most 100 calls/);
  });
});
