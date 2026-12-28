// Types for backend.js, the plain-JavaScript module the widget and the console share. The
// protocol (the node's routes, the devserver's, presence and events) lives there; this only
// tells the React console what it answers.

import type { CalimeroClient } from "@calimero-network/mero-js";
import type { PublicLink } from "./live";
import type { EmbedSites } from "./embedSites";

export { b64ToBytes, fileToB64, presenceValue } from "./util";

/** One presence entry as the node streams it: an account and its state as JSON hex. */
export interface PresenceEntry {
  account: string;
  state: string | null;
}

/** Whether visitors may download agents' files (bytes egress), and whether this agent may switch it. */
export interface Egress {
  declared?: boolean;
  on: boolean;
  canChange?: boolean;
  devserver?: boolean;
}

/** A development account on the devserver. */
export interface DevAccount {
  account: string;
  role: string;
}

export interface AgentBackend {
  readonly mode: "devserver" | "cluster";
  readonly me: string;
  readonly desk: string;
  use(desk: string, account?: string): void;
  view<T = unknown>(method: string, args?: Record<string, unknown>): Promise<T>;
  call<T = unknown>(method: string, args?: Record<string, unknown>): Promise<T>;
  /** Uploads a file as the byte body of `uploadFile`; answers the blob `reply` names. */
  upload(file: File): Promise<string>;
  /** A streamed view (an attachment) as a Blob of type `mime`. */
  file(method: string, args: Record<string, unknown>, mime: string): Promise<Blob>;
  egress(): Promise<Egress>;
  setEgress?: (on: boolean) => Promise<unknown>;
  /** Names from the organization's member metadata: {account: name}. */
  orgNames(): Promise<Record<string, string>>;
  setOrgName(name: string): Promise<void>;
  presence: {
    /** `to`: visitor keys the entry is addressed to (refused `409 FEATURE_NOT_ACTIVE` before cluster version 1.0.3). */
    publish(state: unknown, again?: boolean, to?: string[]): Promise<void>;
    stream(on: (kind: "snapshot" | "presence", data: PresenceEntry[] | PresenceEntry) => void): () => void;
  };
  events(on: (name: string, data: Record<string, unknown>) => void, status: (live: boolean) => void): () => void;
  createPublicLink(): Promise<string>;
  /** The desk's public links, for whoever may change its access (never their tokens). */
  publicLinks(): Promise<PublicLink[]>;
  /**
   * Lets an existing link take the widget's files as one byte body (`maxBodyBytes` 10 MiB); a
   * cluster below 1.0.3 refuses it `409 FEATURE_NOT_ACTIVE`.
   */
  allowLinkUploads(link: string): Promise<void>;
  /** The websites that show the widget from the desk's package, and the organization's switch (`GET /apps/{app}/embed-sites`). */
  embedSites(): Promise<EmbedSites>;
  /**
   * Replaces that list (`PUT /apps/{app}/embed-sites`, with the manager's passkey); a cluster
   * below 1.0.13 refuses it `409 FEATURE_NOT_ACTIVE`.
   */
  setEmbedSites(sites: string[]): Promise<EmbedSites>;
  /** Devserver only. */
  desks?: () => Promise<string[]>;
  accounts?: () => Promise<DevAccount[]>;
}

/** The desk as a visitor through public link `token` (the widget). */
export function visitorBackend(desk: string, token: string): Promise<unknown>;

/** The console's backend: the devserver in a `build:devserver` build, else a cluster through its own client. */
export function agentBackend(): Promise<AgentBackend>;

/** The console's backend on a client the page already signed in. */
export function agentBackendFor(client: CalimeroClient, opts?: { me?: string; sync?: () => void }): AgentBackend;
