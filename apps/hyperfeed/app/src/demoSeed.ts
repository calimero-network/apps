import type { ActionInput, ActionDef, ActionSetView, FeedItem, LensView, NotificationInput, PolicyView, SituationView } from "./hyperfeedTypes";
import chatLens from "./lens/fixtures/chat.json";
import voteLens from "./lens/fixtures/vote.json";
import chatActions from "./actions/fixtures/chat.json";
import docsActions from "./actions/fixtures/docs.json";
import calendarActions from "./actions/fixtures/calendar.json";
import sheetsActions from "./actions/fixtures/sheets.json";
import issuesActions from "./actions/fixtures/issues.json";
import crmActions from "./actions/fixtures/crm.json";
import signActions from "./actions/fixtures/sign.json";
import passActions from "./actions/fixtures/pass.json";
import nodeActions from "./actions/fixtures/node.json";
import { action, fakeHash, notification } from "./demoRows";

/** What the demo's sample day is written into: {@link DemoBackend}'s tables, and the calls it records through. */
export interface SeedTarget {
  now: () => number;
  put: (item: FeedItem) => FeedItem;
  recordAction: (input: ActionInput, at?: number) => Promise<FeedItem>;
  recordNotification: (input: NotificationInput, at?: number) => Promise<FeedItem>;
  items: Map<string, FeedItem>;
  policies: Map<string, PolicyView>;
  lensRows: Map<string, LensView>;
  actionRows: Map<string, ActionSetView>;
  actionModes: Map<string, string>;
  situationRows: Map<string, SituationView>;
  autorunRows: Map<string, { chain: string; at: number; set_at: number; stopped_at: number; fired_at: number }>;
}

const MINUTE = 60_000;

/** Fills a new demo: the morning, and what its agent learned of each app. */
export function seedDemo(demo: SeedTarget) {
  seedMorning(demo);
  seedLenses(demo);
  seedActions(demo);
}

/** The morning the design shows. */
function seedMorning(demo: SeedTarget) {
  const now = demo.now();
  const ago = (minutes: number) => now - minutes * MINUTE;
  for (const [app, agent, n] of [
    ["chat", "act", "push"],
    ["calendar", "ask", "feed"],
    ["sheets", "act", "feed"],
    ["issues", "act", "push"],
    ["docs", "ask", "feed"],
    ["crm", "act", "feed"],
    ["sign", "ask", "push"],
    ["pass", "read", "feed"],
    ["updates", "read", "feed"],
    ["vote", "off", "feed"],
  ] as const) {
    demo.policies.set(app, { app, agent, notifications: n });
  }
  const exec = { intent_hash: fakeHash(1), executor: "relay · tee-eu-3" };
  const done = (minutes: number, input: Partial<ActionInput>) =>
    void demo.recordAction(action({ outcome: "done", ...exec, ...input }), ago(minutes));
  const note = (minutes: number, input: Partial<NotificationInput> & { key: string }) =>
    void demo.recordNotification(notification(input), ago(minutes));

  // Earlier today: replies your agent proposed and you approved, the record
  // the brief's "Always allow" counts.
  const approved = new Map<string, number>();
  for (const [minutes, title, label] of [
    [320, "Replied to Priya about the offsite budget", "DM · Priya Nair"],
    [280, "Sent Tomás the release notes", "DM · Tomás Reid"],
    [230, "Answered Jordan's question about seats", "DM · Jordan Lee"],
  ] as const) {
    approved.set(title, ago(minutes));
    done(minutes, { app: "chat", source_label: label, method: "send_message", undoable: true, title, why: "Drafted from the thread; you approved it." });
  }
  // What your agent got on with by itself.
  done(190, { app: "issues", source_label: "Hyperfeed", method: "create_issue", title: "Filed HF-52 from Tomás's bug report", why: "Tomás reported it in #eng; you asked me to file reports like that." });
  done(170, { app: "sheets", source_label: "Metrics", method: "set_cells", undoable: true, title: "Refreshed last week's numbers in Metrics", why: "The board deck reads from it." });
  done(140, { app: "crm", source_label: "Acme · Sales", method: "add_note", undoable: true, title: "Logged the Northwind call notes on the deal", why: "From the call summary in #sales." });
  done(120, { app: "chat", source_label: "#launch", method: "send_message", undoable: true, title: "Shared the launch checklist in #launch", why: "Ronit asked for it this morning." });
  // Your team, around you: nothing here needed you, so it is filtered out.
  const general = ["Lunch order closes at 12", "Who has the HDMI adapter?", "Office closed Monday", "New coffee machine is in", "Reminder: expenses by Friday"];
  general.forEach((text, i) =>
    note(300 - i * 40, {
      key: `chat-general:${i}`,
      app: "chat",
      source_context: "chat-general",
      source_label: "#general",
      from: ["Ana Ruiz", "Ben Okafor", "People team", "Ana Ruiz", "Finance"][i]!,
      title: "Posted in #general",
      body: text,
      event: "MessageSent",
    }),
  );
  ["Edited the pricing table", "Renamed a section", "Resolved a comment"].forEach((title, i) =>
    note(200 - i * 30, { key: `docs-pricing:${i}`, app: "docs", source_context: "docs-context", source_label: "Pricing v4", from: "Maya Ortiz", title, event: "DocumentChanged" }),
  );
  note(25, { key: "chat-launch:t:0", app: "chat", source_label: "#launch", from: "Ronit Cohen", title: "Posted in #launch", body: "Board deck review moved to 2pm.", event: "MessageSent" });
  note(15, { key: "chat-launch:t:1", app: "chat", source_label: "#launch", from: "Tomás Reid", title: "Posted in #launch", body: "QA signs off the release tonight.", event: "MessageSent" });

  // The stand-up: a chain of one.
  done(105, {
    app: "chat",
    source_label: "#eng-standup",
    method: "send_message",
    undoable: true,
    title: "Posted your stand-up",
    body: "Yesterday: shipped feed grouping. Today: HF-31 and the reconnect bug. Blockers: none.",
    why: "Daily routine you set up, drafted from yesterday's closed issues.",
  });

  // Northwind: a failed CRM update, then a reply the agent drafted for you.
  void demo.recordAction(
    action({
      app: "crm",
      source_label: "Acme · Sales",
      method: "update_deal",
      title: 'Couldn\'t move deal "Northwind" to Negotiation',
      why: "Jordan at Northwind asked for the contract terms.",
      outcome: "failed",
      note: "No write grant in the Sales group yet.",
      chain: "northwind",
      ...exec,
    }),
    ago(93),
  );
  void demo.recordAction(
    action({
      app: "chat",
      source_label: "DM · Jordan Lee",
      method: "send_message",
      undoable: true,
      title: "Reply to Jordan with the contract terms",
      why: "Jordan asked for terms; I drafted a reply from the deal notes.",
      outcome: "proposed",
      chain: "northwind",
      ask: {
        kind: "reply",
        prompt: "Send to Jordan",
        options: [],
        draft: "Hi Jordan, terms are attached: 12 months, net 30, annual billing. Happy to talk through them Thursday.",
      },
    }),
    ago(90),
  );

  // The issue tracker assigns you something; you decide in place.
  note(64, {
    key: "issues-ctx:a>b:0",
    app: "issues",
    source_label: "Hyperfeed",
    from: "Tomás Reid",
    title: "Assigned HF-31 to you",
    body: "Notification grouping drops events when two apps emit in the same block.",
    event: "IssueAssigned",
    needs_you: true,
    ask: { kind: "choose", prompt: "Take it?", options: ["Take it this sprint", "Next sprint", "Hand back to Tomás"], draft: "" },
    item_type: "assignment",
    fields: JSON.stringify({ from: "Tomás Reid", what: "HF-31", detail: "Notification grouping drops events when two apps emit in the same block.", due: "This sprint" }),
  });

  // A calendar invite, answered straight into Calendar.
  note(20, {
    key: "cal-ctx:g>h:0",
    app: "calendar",
    source_label: "Design team",
    from: "Maya Ortiz",
    title: "Invited you to Q3 planning",
    body: "",
    event: "CalendarEventCreated",
    needs_you: true,
    ask: { kind: "choose", prompt: "Going?", options: ["Accept", "Decline"], draft: "" },
    item_type: "invite",
    fields: JSON.stringify({ from: "Maya Ortiz", what: "Q3 planning", when: "Thu 10:00–11:00", where: "Design team" }),
    reply_call: JSON.stringify({ method: "respond", args: { event_id: "evt-q3", answer: "=answer" } }),
  });

  // The agent commented without asking: a breach to keep or undo.
  done(52, {
    app: "docs",
    source_label: "Pricing v4",
    method: "add_comment",
    undoable: true,
    title: 'Left 6 comments on "Pricing v4"',
    body: "Flagged two numbers that disagree with the Metrics sheet.",
    why: "You asked for a review before the pricing call.",
  });

  // A poll you vote in from the feed.
  note(40, {
    key: "vote-ctx:c>d:0",
    app: "vote",
    source_label: "Team offsite",
    from: "Priya Nair",
    title: 'Vote: "Offsite location"',
    body: "",
    event: "PollCreated",
    ask: { kind: "choose", prompt: "Your vote", options: ["Lisbon", "Berlin", "Remote"], draft: "" },
    item_type: "poll",
    fields: JSON.stringify({ from: "Priya Nair", question: "Offsite location", options: ["Lisbon", "Berlin", "Remote"], closes_at: "Tomorrow 18:00" }),
  });

  // #launch: Maya's mention starts a chain the agent works through.
  note(6, {
    key: "chat-launch:e>f:0",
    app: "chat",
    source_label: "#launch",
    from: "Maya Ortiz",
    title: "Mentioned you",
    body: "Can your agent pull last week's numbers into the board deck before 2? And we need the Northwind NDA out today.",
    event: "MessageSent",
    needs_you: true,
    ask: { kind: "reply", prompt: "Reply in #launch", options: ["On it", "After 2pm", "Can you send the deck link?"], draft: "" },
    // Typed by the Chat lens: your reply goes straight into #launch.
    item_type: "message",
    fields: JSON.stringify({ from: "Maya Ortiz", from_id: "maya", text: "Can your agent pull last week's numbers…", where: "#launch", is_dm: false }),
    reply_call: JSON.stringify({"method": "send_message", "args": {"message": "=answer", "mentions": [], "mentions_usernames": [], "parent_message": null, "timestamp": "=str(now_s())", "files": null, "images": null}}),
  });
  done(4, {
    app: "sheets",
    source_label: "Q3 board deck",
    method: "set_cells",
    undoable: true,
    title: 'Pulled 4 KPIs into "Q3 board deck"',
    body: "Revenue, active teams, churn and NPS for last week, with source cells linked.",
    why: "Maya asked for last week's numbers before 2.",
    chain: "chat-launch:e>f:0",
  });
  void demo.recordAction(
    action({
      app: "calendar",
      source_label: "Design team",
      method: "create_event",
      undoable: true,
      title: "Book 20 minutes with Maya to go through the numbers",
      why: "The board deck is due at 2; both of you are free at these times.",
      outcome: "proposed",
      chain: "chat-launch:e>f:0",
      ask: { kind: "choose", prompt: "Pick a slot", options: ["Today 12:30", "Today 13:15", "Tomorrow 09:30"], draft: "" },
    }),
    ago(2),
  );
  void demo.recordAction(
    action({
      app: "sign",
      source_label: "Acme · Legal",
      method: "request_signature",
      category: "sign",
      title: 'Prepared "Vendor NDA — Northwind" for your signature',
      body: "Two fields were filled from the CRM deal.",
      why: "Maya asked to get the NDA out today. Signatures always need your approval.",
      outcome: "proposed",
      chain: "chat-launch:e>f:0",
    }),
    ago(1),
  );
  // The replies you approved: proposed, approved by you, then carried out.
  for (const item of [...demo.items.values()]) {
    const at = approved.get(item.title);
    if (at === undefined || item.kind !== "action") continue;
    demo.put({
      ...item,
      history: [
        { status: "pending", note: "", at: at - 4 * MINUTE },
        { status: "approved", note: "", at: at - 2 * MINUTE },
        { status: "done", note: "Carried out by your agent.", at },
      ],
    });
  }
  // Your agent tells the launch chain as one card, from what it read there.
  demo.situationRows.set("chat-launch:e>f:0", {
    chain: "chat-launch:e>f:0",
    headline: "Maya needs the board numbers and the Northwind NDA before 2",
    summary:
      "Maya asked in #launch for last week's numbers in the board deck and the NDA out today. The numbers are in the deck already; the NDA waits for your signature, and Ronit moved the deck review to 2pm.",
    recommend: "Sign the NDA now, then take the 12:30 slot with Maya to go through the numbers.",
    reason: "The board deck review is at 2pm, and the NDA has to go out today.",
    score: 85,
    due_at: now + 40 * MINUTE,
    sources: 6,
    apps: 3,
    author: "Hyperfeed",
    draft: "",
    draft_for: "",
    updated_at: now,
  });
  // Jordan's reply goes ahead at the end of the day unless you stop it.
  const jordan = [...demo.items.values()].find((i) => i.title === "Reply to Jordan with the contract terms");
  if (jordan) demo.autorunRows.set(jordan.id, { chain: jordan.chain, at: now + 80 * MINUTE, set_at: ago(30), stopped_at: 0, fired_at: 0 });
}

/** What the pretend agent learned: Chat's actions in force (editing your messages set to act), the other core apps' and node management's waiting for you. */
/** What the pretend agent learned: Chat in use, Vote waiting for you. */
export function seedLenses(demo: SeedTarget) {
  const at = demo.now();
  demo.lensRows.set("chat@demo-chat", {
    app: "chat",
    application_id: "demo-chat",
    spec: JSON.stringify(chatLens),
    summary: "DMs, mentions of you or of everyone, and your role changing; answers with send_message.",
    status: "approved",
    updated_at: at - 3 * 60 * MINUTE,
  });
  demo.lensRows.set("vote@demo-vote", {
    app: "vote",
    application_id: "demo-vote",
    spec: JSON.stringify(voteLens),
    summary: "Polls you can vote in, as they open. Ballots are sealed: you vote in the Vote app.",
    status: "proposed",
    updated_at: at - 5 * MINUTE,
  });
}

/** The actions the pretend agent learned: Chat in use, the rest waiting for you. */
function seedActions(demo: SeedTarget) {
  const at = demo.now();
  demo.actionRows.set("chat@demo-chat", {
    app: "chat",
    application_id: "demo-chat",
    actions: chatActions as ActionDef[],
    summary: "Reading, sending, editing and deleting your messages; drafts, reactions, your profile and roles.",
    status: "approved",
    updated_at: at - 3 * 60 * MINUTE,
  });
  demo.actionModes.set("chat/edit", "act");
  demo.actionRows.set("docs@demo-docs", {
    app: "docs",
    application_id: "demo-docs",
    actions: docsActions as ActionDef[],
    summary: "Reading, creating, editing and commenting on documents; tags, archive, and deleting.",
    status: "proposed",
    updated_at: at - 4 * MINUTE,
  });
  // The other core apps' actions, learned and waiting for you.
  const waiting: [string, unknown, string][] = [
    ["calendar", calendarActions, "Reading, adding, changing and deleting events, and your display name."],
    ["sheets", sheetsActions, "Reading and editing workbooks, comments, charts and links; roles, protected ranges and deleting."],
    ["issues", issuesActions, "Reading, filing, triaging and commenting on issues, and deleting them."],
    ["crm", crmActions, "Reading the pipeline; contacts, deals, activities and stages; deleting."],
    ["sign", signActions, "Reading, uploading and signing documents; signers, shared spaces and deleting."],
    ["pass", passActions, "Reading the vault and its secrets; adding, trashing and purging secrets; devices and members."],
    ["node", nodeActions, "Seeing what's on your node; installing apps, making and joining spaces, inviting people, leaving and deleting."],
  ];
  waiting.forEach(([app, actions, summary], i) => {
    demo.actionRows.set(`${app}@demo-${app}`, {
      app,
      application_id: `demo-${app}`,
      actions: actions as ActionDef[],
      summary,
      status: "proposed",
      updated_at: at - (5 + i) * MINUTE,
    });
  });
}
