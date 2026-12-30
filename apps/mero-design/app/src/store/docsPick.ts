import { create } from "zustand";
import type { DocsPick } from "@calimero-apps/passkey";

export const NO_BOARD_HINT = "Open the board to show.";

/** What the open board gives a document that asked for one (`DocsPicker`, in the shell). */
export const useDocsPick = create<{ pick: DocsPick | null; hint: string }>(() => ({ pick: null, hint: NO_BOARD_HINT }));
