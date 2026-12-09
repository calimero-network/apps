import { createContext } from "react";
import type { Role } from "../api/clientApi";

/** The caller's role in the open conversation, read once by `ChatDisplaySplit`. */
export const ChannelRoleContext = createContext<Role>("User");
