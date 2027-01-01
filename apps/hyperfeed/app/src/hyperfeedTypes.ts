/**
 * The shapes the Hyperfeed contract takes and answers, from the generated client
 * (`src/generated/client.ts`). `#[serde(default)]` fields, there for rows older
 * agents wrote, read as optional in the ABI while the contract always writes
 * them, and the demo fills them too: {@link Complete} says so for the records
 * that have some.
 */
import type * as Generated from "./generated/client";

/** `T` with every field present. */
type Complete<T> = { [K in keyof T]-?: NonNullable<T[K]> };

export type ActionInput = Complete<Generated.ActionInput>;
export type NotificationInput = Complete<Generated.NotificationInput>;
/** The two a feed made by an earlier Hyperfeed does not answer yet. */
type Newer = "settled_by_you" | "by";
export type FeedItem = Complete<Omit<Generated.FeedItem, Newer>> & Partial<Pick<Generated.FeedItem, Newer>>;
export type SettingsView = Complete<Generated.SettingsView>;
export type FeedPage = Omit<Complete<Generated.FeedPage>, "items"> & { items: FeedItem[] };

export type {
  AccessView,
  ActionDef,
  ActionModeView,
  ActionSetView,
  AgentAccountView,
  AgentRuleView,
  AiView,
  AppCount,
  Ask,
  AssignmentView,
  Attachment,
  AutorunView,
  CheckpointInput,
  CheckpointView,
  Folder,
  LensView,
  LinkView,
  PolicyView,
  PrInput,
  PrView,
  PushDeviceInput,
  PushDeviceView,
  PushKeyView,
  ReachLine,
  ReachView,
  RuleProposalView,
  RuleView,
  SituationInput,
  SituationView,
  Step,
  TurnStep,
  Verdict,
  WatchInput,
  WatchView,
} from "./generated/client";
