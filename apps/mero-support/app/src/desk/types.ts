// What the desk's views answer (logic/res/abi.json). Numbers the ABI types `u64` arrive as
// strings; `u64_number` and the small ints arrive as numbers.

export type Status = 'open' | 'pending' | 'solved' | 'closed';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';

export interface Conversation {
  id: string;
  kind: 'chat' | 'ticket' | string;
  subject: string;
  status: Status | string;
  priority: Priority | string;
  assignee: string | null;
  requester: string;
  requesterName: string;
  requesterEmail: string;
  verified: boolean;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  firstResponseAt: string;
  dueAt: string;
  breached: boolean;
  messages: string;
  lastFrom: string;
  preview: string;
  /** "0" unrated, "1" bad, "2" good. */
  rating: string;
  ratingComment: string;
}

export interface Attachment {
  n: string;
  name: string;
  mime: string;
  size: string;
  image: boolean;
}

export interface Message {
  seq: string;
  kind: 'customer' | 'agent' | 'note' | 'system' | string;
  author: string;
  body: string;
  at: string;
  attachments: Attachment[];
}

export interface Typing {
  name: string;
  until: string;
}

export interface Thread {
  conversation: Conversation;
  messages: Message[];
  typing: Typing[];
}

export type Counts = Record<string, number>;

export interface Inbox {
  conversations: Conversation[];
  next: string | null;
  counts: Counts;
}

export interface SearchHit {
  conversation: Conversation;
  snippet: string;
}

export interface Article {
  id: string;
  title: string;
  body: string;
  category: string;
  published: boolean;
  author: string;
  updatedAt: string;
  helpful: string;
  unhelpful: string;
}

export interface Suggestion {
  article: Article;
  matched: string[];
}

export interface Customer {
  key: string;
  name: string;
  email: string;
  userId: string | null;
  verified: boolean;
  firstSeen: string;
  lastSeen: string;
}

export interface CustomerConversation {
  id: string;
  kind: string;
  subject: string;
  status: string;
  preview: string;
  lastFrom: string;
  updatedAt: string;
  unread: string;
}

export interface WidgetConfig {
  title: string;
  greeting: string;
  color: string;
  offlineMessage: string;
  requireEmail: boolean;
}

export interface HoursWindow {
  day: number;
  open: number;
  close: number;
}

export interface Hours {
  enabled: boolean;
  utcOffsetMinutes: number;
  windows: HoursWindow[];
}

export interface Sla {
  low: number;
  normal: number;
  high: number;
  urgent: number;
}

export interface DeskSettings {
  widget: WidgetConfig;
  sla: Sla;
  hours: Hours;
  identityVerification: boolean;
  macros: Record<string, string>;
  available: string[];
  me: string;
  admin: boolean;
  names: Record<string, string>;
  /** The room visitors' files take on the desk, and how much there is. */
  storage: { files: string; maxFiles: string; bytes: string; maxBytes: string };
}

export interface Stats {
  counts: Counts;
  createdPerDay: Record<string, number>;
  medianFirstResponseMinutes: number | null;
  medianResolutionMinutes: number | null;
  rated: number;
  ratedGood: number;
  slaBreaches: number;
  byAgent: Record<string, number>;
}

/** What one agent's console publishes on the desk's presence channel. */
export interface Here {
  conv: string | null;
  writing: 'reply' | 'note' | null;
}
