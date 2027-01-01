/**
 * What the site says about each of Hyperfeed's apps, at `/apps/{slug}`. Every
 * line was read off the app (its README and contract): when an app changes,
 * its entry changes with it.
 *
 * `vite.config.ts` reads this too, for each page's own title and description,
 * so it imports nothing.
 */
export interface AppCopy {
  /** Its address on the site and under `hyperfeed.me`, and its key in `../../app/src/catalog.ts`. */
  slug: string;
  package: string;
  name: string;
  /** One line, for the list of apps and for search results. */
  summary: string;
  headline: string;
  lead: string;
  features: readonly { title: string; body: string }[];
  steps: readonly string[];
  /** What it sends to your feed, where it is one that does. */
  feed?: string;
  /** What is particular to this app about who reads what. */
  privacy: string;
  /** What the picture or clip shows, for someone who cannot see it. */
  picture: string;
}

export const APPS: readonly AppCopy[] = [
  {
    slug: "chat",
    package: "com.calimero.chat",
    name: "Chat",
    summary: "Channels, threads and direct messages for your team.",
    headline: "Settle it in one conversation.",
    lead: "Channels for the work, threads for the detail, and direct messages for everything else.",
    features: [
      { title: "Open and private channels", body: "Open channels are there for everyone in Chat. Private ones show only to the people you add." },
      { title: "Threads and reactions", body: "Answer one message without interrupting the rest, or answer it with an emoji." },
      { title: "Files and images", body: "Drop them into the conversation they belong to." },
      { title: "Picks up where you left off", body: "Drafts are kept, and what you have not read is marked." },
    ],
    steps: ["Create a workspace and name it.", "Invite your team with a link.", "Start a channel, and say hello."],
    feed: "Mentions, direct messages and @everyone reach your feed, and you answer from there.",
    privacy: "A private channel is open only to the people in it.",
    picture: "A team agreeing on a launch date in a Chat channel, with a thread open beside it",
  },
  {
    slug: "crm",
    package: "com.calimero.mero-crm",
    name: "CRM",
    summary: "A sales pipeline that keeps the next step in sight.",
    headline: "Know what happens next on every deal.",
    lead: "A visual pipeline, the people behind each deal, and a to-do list that puts overdue follow-ups first.",
    features: [
      { title: "A pipeline you drag", body: "One column per stage, with its count, total and weighted value. Drop a deal on Won or Lost to close it." },
      { title: "The next step on every card", body: "Calls, meetings, tasks and emails with a date. A deal nobody has touched is flagged." },
      { title: "Automations", body: "When a deal enters a stage, schedule the follow-up by itself, whoever moved it." },
      { title: "Insights", body: "Win rate, sales cycle, forecast by month, and why deals are lost." },
    ],
    steps: ["Create a pipeline. It comes with stages you can change.", "Add your first deal and its next step.", "Invite the people who sell with you."],
    feed: "Deals and activities given to you, and notes on your deals, reach your feed.",
    privacy: "Your customer list is open to the people in your workspace, and to nobody outside it.",
    picture: "A CRM pipeline with seven open deals across five stages, each showing its next step",
  },
  {
    slug: "calendar",
    package: "com.calimero.mero-calendar",
    name: "Calendar",
    summary: "Shared team calendars, private events and booking links.",
    headline: "One calendar for the team, and room for your own.",
    lead: "Plan together, keep private events private, and let people outside book time with you.",
    features: [
      { title: "Shared calendars", body: "Everyone in the team sees the calendar. Only you change the events you own." },
      { title: "Private events", body: "An event with nobody else in it is read by you alone." },
      { title: "Booking links", body: "Send a link and someone without an account picks a free time, then moves or cancels it themselves." },
      { title: "Week, month and year", body: "Look at the days ahead or the whole year, in light or dark." },
    ],
    steps: ["Create your team and its first calendar.", "Add an event and choose who is invited.", "Make a booking link for people outside."],
    feed: "Invitations, changes to them, and bookings through your links reach your feed.",
    privacy: "Only an event’s owner and the people invited can read it.",
    picture: "A team calendar showing one working week of meetings",
  },
  {
    slug: "docs",
    package: "com.calimero.mero-drive-docs",
    name: "Docs",
    summary: "Folders of documents your team writes together, live.",
    headline: "Write it together, find it later.",
    lead: "Rich documents in folders, with everyone’s cursor on the page and comments beside it.",
    features: [
      { title: "Live editing", body: "Several people write in the same document at once, and see each other do it." },
      { title: "Folders with their own rules", body: "Open to the team, or by invitation. In each one people manage, edit or only read." },
      { title: "Comments and mentions", body: "Talk about the text next to the text." },
      { title: "Search, tags and saved views", body: "Find a document by what it says, and pin the lists you use." },
    ],
    steps: ["Create a workspace and a folder.", "Write your first document.", "Invite people to the folder."],
    feed: "New comments on documents you wrote or commented on reach your feed.",
    privacy: "A folder by invitation is closed to everyone else in the workspace.",
    picture: "A launch plan open in Docs, with its folder on the left and comments on the right",
  },
  {
    slug: "sheets",
    package: "com.calimero.mero-sheets",
    name: "Sheets",
    summary: "Spreadsheets with live cursors, formulas and charts.",
    headline: "Fill in the numbers together.",
    lead: "A spreadsheet your team works in at the same time, with the formulas and formats you already know.",
    features: [
      { title: "Formulas that help", body: "Lookups, conditional totals, text and dates, suggested as you type and explained beside the cell." },
      { title: "Live, with roles", body: "See who is in which cell. Decide who edits, who comments and who only reads." },
      { title: "Protected ranges", body: "Lock the cells that must not change." },
      { title: "In and out", body: "Import a spreadsheet you have, and download one when someone needs the file." },
    ],
    steps: ["Create a workspace and a spreadsheet, or import one.", "Invite your team.", "Add a comment where a number needs explaining."],
    feed: "Mentions, replies in your comment threads, and alerts that name you reach your feed.",
    privacy: "A private sheet shows to nobody but you, even in a shared workbook.",
    picture: "Two people filling in a quarterly budget in Sheets while the totals keep up",
  },
  {
    slug: "issues",
    package: "com.calimero.mero-issue-tracker",
    name: "Issues",
    summary: "Tasks, bugs and requests for any team.",
    headline: "Everyone knows who has it.",
    lead: "Plan the work, give each piece to someone, and discuss it in one place. It takes a title to start.",
    features: [
      { title: "Tasks, bugs and requests", body: "Only the title is needed. Add what done means, a due date or a priority when they help." },
      { title: "List or board", body: "Filter the list, or move cards from Open to Done." },
      { title: "Comments and labels", body: "Keep the discussion with the work it is about." },
      { title: "Copy as prompt", body: "Turn an issue into a clear request for your AI assistant with one click." },
    ],
    steps: ["Create a workspace and your first project.", "Add an issue and give it to someone.", "Invite the rest of the team."],
    feed: "Issues assigned to you and comments on yours reach your feed.",
    privacy: "Projects are read by the people in your workspace, and nobody outside it.",
    picture: "An issue board with columns for open, in progress, blocked and done",
  },
  {
    slug: "design",
    package: "com.calimero.mero-design",
    name: "Design",
    summary: "One canvas to draw, comment and present on.",
    headline: "Draw it, discuss it, present it.",
    lead: "An endless canvas for screens, diagrams and ideas, with your team on it at the same time.",
    features: [
      { title: "Everything you need to sketch", body: "Shapes, arrows, freehand lines, text, notes, images and SVGs." },
      { title: "Screens and Present", body: "Arrange screens on the board, then show them one by one." },
      { title: "Comments on the board", body: "Point at the part you mean, and reply in a thread." },
      { title: "Take it with you", body: "Export the board as PNG or SVG." },
    ],
    steps: ["Create a team and a board.", "Start from the example, or from nothing.", "Invite people to draw with you."],
    feed: "Comments and replies on your boards reach your feed.",
    privacy: "Boards are open to the people in your team, and nobody outside it.",
    picture: "Two people working on the screens of an app on one Design board",
  },
  {
    slug: "sign",
    package: "com.calimero.mero-sign",
    name: "Sign",
    summary: "Send a PDF, collect signatures, download the signed copy.",
    headline: "Signed, without the paper chase.",
    lead: "Upload a PDF, choose who signs it, and see at a glance whose signature is missing.",
    features: [
      { title: "Agreements with their people", body: "Decide who reads, who signs and who manages each one." },
      { title: "Your signatures, kept", body: "Draw a signature once and use it again. Your library is yours alone." },
      { title: "One file for everyone", body: "Everyone signs the file as it was uploaded. The signed copy lists who signed and when." },
      { title: "Clear status", body: "Awaiting signatures, in progress or signed, on every document." },
    ],
    steps: ["Create a workspace and an agreement.", "Invite the people who sign.", "Upload the PDF, and sign it."],
    feed: "Documents to sign, and yours once everyone has signed, reach your feed.",
    privacy: "Documents stay with the agreement they belong to, among the people in your workspace.",
    picture: "An agreement in Sign with three documents awaiting signatures",
  },
  {
    slug: "forms",
    package: "com.calimero.mero-forms",
    name: "Forms",
    summary: "Ask on your website, and turn answers into deals.",
    headline: "Ask once. Every answer finds its place.",
    lead: "Build a form in minutes, share it by link or from your website, and send the answers to CRM as they arrive.",
    features: [
      { title: "Questions that check themselves", body: "Email, phone, number, date, choices and more. An answer that does not fit is refused." },
      { title: "Three ways in", body: "A public link, your own website, or a teammate typing it in." },
      { title: "Straight into CRM", body: "Each response can become a contact and a deal in the stage you choose." },
      { title: "Read the results", body: "A summary of every choice, a table you can search, and a CSV when you need one." },
    ],
    steps: ["Start from a template, or an empty form.", "Share its public link or connect your website.", "Connect it to a CRM pipeline, if you use one."],
    feed: "New responses to your team’s forms reach your feed.",
    privacy: "Only the form’s team reads the responses. A website’s key can answer one form and do nothing else.",
    picture: "Responses to a demo request form, with a summary of the answers above the table",
  },
  {
    slug: "pass",
    package: "com.calimero.mero-pass",
    name: "Pass",
    summary: "Shared passwords, encrypted before they leave your browser.",
    headline: "Share the password, not the risk.",
    lead: "Vaults for passwords, codes, keys and cards, encrypted on your device and shared with the people you choose.",
    features: [
      { title: "Encrypted in your browser", body: "Names, fields and tags are encrypted before they are sent. The key stays with your devices." },
      { title: "Vaults for each team", body: "Open to everyone in Pass, or by invitation." },
      { title: "One-time codes and passwords", body: "Live codes beside the login they belong to, and a generator for strong passwords." },
      { title: "Password health", body: "See which are weak, reused or old." },
    ],
    steps: ["Protect your browser with a passkey or a passphrase.", "Save the recovery key somewhere safe. It cannot be reset for you.", "Create a vault and add your first item."],
    privacy: "What is in a vault is encrypted on your device. Removing someone changes the vault’s key.",
    picture: "A shared office vault in Pass with five logins, their passwords hidden",
  },
  {
    slug: "support",
    package: "com.calimero.mero-support",
    name: "Support",
    summary: "Live chat, tickets and a help center for your website.",
    headline: "Answer your customers in one inbox.",
    lead: "A chat widget and a help center for your website, and one shared inbox for your team.",
    features: [
      { title: "Live chat and tickets", body: "Customers write from your website. Requests by phone or email go in the same inbox." },
      { title: "An inbox that shares the work", body: "New chats go in turn to whoever is available, and you see who else has a conversation open." },
      { title: "Answers, suggested", body: "Your help articles are suggested to customers while they type, and to your team beside each conversation." },
      { title: "Targets, hours and reports", body: "See which first replies are due or late, set your business hours, and follow satisfaction." },
    ],
    steps: ["Create your help desk.", "Paste the widget’s code into your website.", "Mark yourself available, and answer."],
    privacy: "A visitor sees only their own conversations and the articles you publish. Internal notes never reach them.",
    picture: "A group booking question in Support, with the team’s reply and an internal note",
  },
];

export const appBySlug = (slug: string | undefined): AppCopy | undefined => APPS.find((a) => a.slug === slug);

/** The title and description of a page of the site, as search results and shared links show them. */
export interface PageHead {
  path: string;
  title: string;
  description: string;
  /** The app whose picture it is shared with. */
  picture?: string;
}

export const HEADS: readonly PageHead[] = [
  { path: "/apps", title: "Apps · Hyperfeed", description: "Chat, CRM, Calendar, Docs, Sheets and more: one account opens them all, and what needs you comes to one feed." },
  ...APPS.map((a) => ({ path: `/apps/${a.slug}`, title: `Hyperfeed ${a.name}: ${a.headline.replace(/\.$/, "")}`, description: a.lead, picture: a.slug })),
];
