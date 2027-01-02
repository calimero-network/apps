import { createContext } from "react";
import type { Role } from "../api/clientApi";

/** The caller's role in the open conversation, read once by `ChatDisplaySplit`; `null` until read. */
export const ChannelRoleContext = createContext<Role | null>(null);
