import { create } from "zustand";
import type { DocsPick } from "@calimero-apps/passkey";

export const NO_BOARD_HINT = "Open the board to show.";
export const BOARD_OUT_OF_REACH = "This board is gone, or you don't have access to it.";
export const BOARD_VIEW_ONLY = "You can only view this board. Someone who can edit it can show it here.";
export const BOARD_EMPTY = "This board is empty.";

interface DocsPickState {
  pick: DocsPick | null;
  hint: string;
  /** The open board, as `placeKey` writes it: what a pasted address may name. */
  place: string | null;
  /** Why the board an address named can't be shown. */
  refusal: string | null;
}
export const NOTHING_OPEN: DocsPickState = { pick: null, hint: NO_BOARD_HINT, place: null, refusal: null };

/** What the open board gives a document that asked for one (`DocsPicker`, in the shell). */
export const useDocsPick = create<DocsPickState>(() => NOTHING_OPEN);
