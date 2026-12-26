import { Link } from "react-router-dom";
import "./landing.css";
import { LandingShell } from "./chrome";

/**
 * Hyperfeed's own documentation, at /docs.
 *
 * Every concept and storage claim here was read off the contract
 * (logic/src/lib.rs) and the app, not from memory: when a contract changes,
 * this page changes with it.
 */
type Section = {
  id: string;
  heading: string;
  paragraphs?: string[];
  terms?: { term: string; def: string }[];
  steps?: string[];
  bullets?: string[];
};

const SECTIONS: Section[] = [
  {
    id: "concepts",
    heading: "The words, and what they mean here",
    paragraphs: [
      "Your feed is one app of your own. You create it, and only you, your agent and the apps you connect write to it. Nothing in it is shared with anyone else.",
    ],
    terms: [
      { term: "Action", def: "Something your agent did, or wants to do: an app, a method, a title and its reason. A proposal waits for you; an outcome is reported after the fact." },
      { term: "Notification", def: "Something one of your apps said that concerns you, recorded through a lens you approved. Each carries a key, so two devices watching the same app record it once." },
      { term: "Chain", def: "The rows that happened because of one another: a mention, the agent’s proposal in answer to it, your decision, the outcome. The feed shows one row per chain." },
      { term: "Lane", def: "Where a chain sits: To do when anything in it needs you, In progress while your agent or the feed carries it, Done otherwise." },
      { term: "Ask", def: "How a row is answered in place: reply with text, choose one of a few options, or confirm with one button." },
      { term: "Policy", def: "What your agent may do in one app: act, ask first, read only, or off. An app you never set asks first." },
      { term: "Guard", def: "A kind of action that always needs you, whatever the app’s policy: signing, money, new contacts and deleting are on until you turn them off." },
      { term: "Lens", def: "What your feed reads from one app version: which events concern you and how they read. Your agent proposes one; nothing is recorded until you approve it in Settings → Lenses." },
    ],
  },
  {
    id: "start",
    heading: "Getting started",
    paragraphs: ["To look around first, open the demo: the same screens against a feed kept in your browser, with a pretend agent. Nothing to install."],
    steps: [
      "Sign in: press Open your feed and sign in with a passkey, or create an account; then create your feed.",
      "Create your feed: one button makes it. In Settings → Connected apps, connect the apps you want to hear from.",
      "Set your rules: in Settings → Controls, choose what your agent may do in each app, and which guards always ask you.",
      "Turn on Recommendations, in Settings → Controls. Hyperfeed then reads what needs you, drafts your replies and answers you in Chat, with nothing to install.",
    ],
  },
  {
    id: "using",
    heading: "Working through your feed",
    bullets: [
      "Open a row to see its whole thread, its answer box and its actions. Act on it and the next row opens.",
      "J and K move between rows, E archives, S puts a row away for three hours, O opens it in its app, U undoes, Esc closes.",
      "Archive all done clears the Done lane. An archived chain comes back by itself when something new happens in it; Archived lists the rest.",
      "Open in its app shows the app beside the feed, at the row’s channel or document. It is signed in already if you approved Hyperfeed’s apps when you signed in.",
      "The feed’s id beside the brand switches between your feeds without signing in again, and makes a new one.",
    ],
  },
  {
    id: "agent",
    heading: "Your agent",
    bullets: [
      "Every call your agent makes through Hyperfeed is checked against your rules before it runs. Writes it may make run and are logged; guarded ones wait for you in To do; refused ones never run.",
      "You don’t need an agent to use Hyperfeed. An agent for your own computer, which works with files, a shell and git, is not available for this version yet.",
      "Your agent can never answer for you: approving, answering and changing your rules are refused to it.",
      "The header shows Agent live while an agent has reported in during the last 90 seconds. Without one it shows whether Recommendations are on, off or failing. It shows Agent paused when you paused it.",
    ],
  },
  {
    id: "storage",
    heading: "What is stored, and where",
    bullets: [
      "Actions, notifications and your messages with your agent, each keeping its full history of steps, so every device shows the same flow in the same order.",
      "Your policy per app, your guards, the pause switch and the chains you archived, each where the latest decision wins.",
      "The lenses you approved, per app version, and when each agent last reported in.",
      "Nothing from your other apps but what their events said about you: a title, a sender, a short body.",
    ],
    paragraphs: [
      "Your feed is kept on sealed servers, several copies of it, encrypted on disk and in use. Your browser checks what each server runs before it sends anything. We can see how busy a server is, never what is in your feed. An agent you connect reads what you let it read.",
    ],
  },
  {
    id: "trouble",
    heading: "When something looks wrong",
    terms: [
      { term: "No agent connected", def: "This feed has no agent, and no Confidential Inference to write recommendations. Create a new feed to get Recommendations." },
      { term: "Recommendations failing", def: "The last request to the language model failed. Settings → Controls says why, for example that today’s requests are used up." },
      { term: "A notification never arrived", def: "Check Settings → Connected apps: a connected app sends what concerns you with this page closed too. For an app you did not connect, check Settings → Lenses: with no approved lens it records nothing, and only while this page is open." },
      { term: "You approved and nothing happened", def: "Replies are sent from this page, so keep it open until the row says Sent. Any other approved action waits for an agent to carry it out." },
      { term: "Your agent asked when it could have acted", def: "A guard is on for that kind of action, the app is set to ask first, or the agent is paused. Settings → Controls shows all three." },
    ],
  },
];

export default function DocsPage() {
  return (
    <LandingShell page="docs">
      <div className="hl-wrap hl-docs">
        <nav className="hl-toc" aria-label="On this page">
          <span className="hl-toc-h">Docs</span>
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`}>
              {s.heading}
            </a>
          ))}
          <Link to="/demo">Try the demo →</Link>
        </nav>
        <article className="hl-doc">
          <div className="hl-stack">
            <span className="hl-eyebrow">Documentation</span>
            <h1 className="hl-h2">How Hyperfeed works</h1>
            <p className="hl-lead">
              One feed for your agent and your apps. Here is what it holds, what your agent may do, and what to
              check when something looks wrong.
            </p>
          </div>
          {SECTIONS.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`}>
              <h2 id={`${s.id}-h`} className="hl-h3">
                {s.heading}
              </h2>
              {s.paragraphs?.map((p) => <p key={p}>{p}</p>)}
              {s.terms && (
                <dl className="hl-terms">
                  {s.terms.map((t) => (
                    <div key={t.term}>
                      <dt>{t.term}</dt>
                      <dd>{t.def}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {s.steps && (
                <ol className="hl-doc-steps">
                  {s.steps.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ol>
              )}
              {s.bullets && (
                <ul>
                  {s.bullets.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </article>
      </div>
    </LandingShell>
  );
}
