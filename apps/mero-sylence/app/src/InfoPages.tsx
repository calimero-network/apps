import { useEffect, type ReactNode } from "react";
import { REPO_URL } from "./Landing";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { CALLS_PER_PACK, PACK_PRICE_CENTS, dollars } from "./lib/billing";
import { PricingPage } from "./PricingTiers";
import type { Doc } from "./route";

export type InfoDoc = Doc;

export const INFO_DOCS: { doc: InfoDoc; label: string; title: string }[] = [
  { doc: "faq", label: "FAQ", title: "Sylence FAQ" },
  { doc: "pricing", label: "Pricing", title: "Sylence pricing" },
  { doc: "privacy", label: "Privacy", title: "Sylence privacy policy" },
  { doc: "terms", label: "Terms", title: "Sylence terms of service" },
  { doc: "refunds", label: "Refunds", title: "Sylence refund policy" },
];

const UPDATED = "December 4, 2026";
const ISSUES_URL = "https://github.com/calimero-network/apps/issues";
const PRICE = dollars(PACK_PRICE_CENTS);
const PACK = `${CALLS_PER_PACK} calls`;

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function usePageTitle(title: string) {
  useEffect(() => {
    const before = document.title;
    document.title = title;
    if (!navigator.userAgent.includes("jsdom")) window.scrollTo(0, 0);
    return () => {
      document.title = before;
    };
  }, [title]);
}

/** FAQ, pricing, privacy policy, terms of service or refund policy, in the landing page's frame. */
export function InfoPage({ doc }: { doc: InfoDoc }) {
  if (doc === "pricing") return <PricingPage />;
  return <InfoDocPage doc={doc} />;
}

function InfoDocPage({ doc }: { doc: InfoDoc }) {
  const meta = INFO_DOCS.find((d) => d.doc === doc)!;
  usePageTitle(meta.title);
  return (
    <article className="info" aria-labelledby="info-title" data-testid={`info-${doc}`}>
      <nav className="info-tabs" aria-label="Help and legal">
        {INFO_DOCS.map((d) => (
          <a key={d.doc} href={`#/${d.doc}`} aria-current={d.doc === doc ? "page" : undefined}>
            {d.label}
          </a>
        ))}
      </nav>
      {doc === "faq" && <Faq />}
      {doc === "privacy" && <Privacy />}
      {doc === "terms" && <Terms />}
      {doc === "refunds" && <Refunds />}
    </article>
  );
}

/** An address that names no page. */
export function NotFound() {
  usePageTitle("Page not found · Sylence");
  return (
    <article className="info notfound" aria-labelledby="info-title" data-testid="not-found">
      <header className="info-head">
        <span className="notfound-code" aria-hidden="true">
          404
        </span>
        <h1 id="info-title">This page doesn&apos;t exist</h1>
        <p className="lede">The link may be old or mistyped. Your meetings are where you left them.</p>
        <div className="notfound-actions">
          <a className="btn primary" href="#/">
            Go to Sylence
          </a>
          <a className="btn" href="#/faq">
            Read the FAQ
          </a>
        </div>
      </header>
    </article>
  );
}

function Head({ eyebrow, title, lede }: { eyebrow: string; title: string; lede: ReactNode }) {
  return (
    <header className="info-head">
      <span className="install-eyebrow">{eyebrow}</span>
      <h1 id="info-title">{title}</h1>
      <p className="lede">{lede}</p>
    </header>
  );
}

const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: "What does Sylence record?",
    a: (
      <p>
        The audio of the browser tab you choose, and your microphone if you allow it. Nothing is recorded until you open
        Sylence on that tab and press Record meeting, and it stops when you press Stop or close the tab.
      </p>
    ),
  },
  {
    q: "Does a bot join the call?",
    a: <p>No. Sylence works inside your own browser tab, so nobody else in the call sees a new participant.</p>,
  },
  {
    q: "What's the difference between Free and Cloud AI?",
    a: (
      <p>
        On Free, everything runs on your own computer: the speech and notes models download once and then transcribe and
        analyze your calls there, as many as you like. With Cloud AI, your calls are transcribed, saved and analyzed in
        the cloud instead, so there is nothing to download and it works on any laptop or desktop
        {CLOUD_AI_READY ? "" : " (coming soon)"}. See{" "}
        <a href="#/pricing">pricing</a> for the details.
      </p>
    ),
  },
  {
    q: "How much does Cloud AI cost?",
    a: (
      <p>
        {!CLOUD_AI_READY && <>Cloud AI is coming soon. </>}
        {PRICE} for {PACK}. You pay once and nothing renews. When you have used your calls, Cloud AI pauses until you buy
        another {PACK}; the free plan keeps working on your computer in the meantime.
      </p>
    ),
  },
  {
    q: "What counts as a call?",
    a: (
      <p>
        One meeting analyzed by Cloud AI, whatever its length; one interview review; or one comparison of candidates.
        Re-running on the same content is free; once a transcript or a brief changes, the next run uses a call. If Cloud
        AI can&apos;t finish, the call goes back to your balance.
      </p>
    ),
  },
  {
    q: "Can I get a refund?",
    a: (
      <p>
        No. Purchases are final, so try the free plan first. The <a href="#/refunds">refund policy</a> has the details,
        including what happens if you are charged by mistake.
      </p>
    ),
  },
  {
    q: "Where does the audio go?",
    a: (
      <p>
        To your own workspace, sealed. On Free, speech becomes text on your computer first; with Cloud AI, it becomes
        text in the cloud. The audio and the transcript are saved to your workspace on a Calimero node that runs in a
        secure enclave, so only your workspace&apos;s members can play or read them.
      </p>
    ),
  },
  {
    q: "Where are transcripts kept, and who can read them?",
    a: (
      <p>
        In the workspace you pick, on your organization&apos;s Calimero nodes, which run in secure enclaves: sealed
        hardware that keeps the data encrypted while it is stored and used. Only the members of that workspace can read
        the transcripts, play the audio, search them and tick off action items.
      </p>
    ),
  },
  {
    q: "Which call apps and computers does it work with?",
    a: (
      <p>
        Google Meet, Zoom and Microsoft Teams in the browser, or any tab that plays a call. Sylence runs in Chrome, Brave
        and Edge on a laptop or desktop. The free plan is best on a recent computer, because the models run on it; Cloud
        AI works on any of them. Firefox, Safari and phones are not supported.
      </p>
    ),
  },
  {
    q: "How does it know who said what?",
    a: (
      <p>
        While it records, Sylence reads which participant the call page shows as speaking, and labels each line with
        that name. Each speaker also gets a colour, always shown next to their name.
      </p>
    ),
  },
  {
    q: "Can I upload a recording instead?",
    a: (
      <p>
        Yes. On the meetings page, choose Upload and pick an mp3, m4a, wav, ogg or mp4 file. Sylence transcribes it,
        tells the voices apart (Speaker 1, Speaker 2, and so on, which you can rename), and saves it as a meeting with
        the audio attached. Play it back and the line being said is highlighted; click any line to jump there.
      </p>
    ),
  },
  {
    q: "What do the people insights show?",
    a: (
      <p>
        For each person in a meeting: talk time and share, words, turns, longest stretch, pace and questions asked.
        Choose Analyze for more: each person&apos;s tone, a short profile, their key points and their action items.
      </p>
    ),
  },
  {
    q: "Do I need an account?",
    a: (
      <p>
        Yes, a Calimero account and a workspace. You sign in with a passkey, so there is no password to remember.
      </p>
    ),
  },
  {
    q: "Can I export or delete a meeting?",
    a: (
      <p>
        Every meeting can be copied or downloaded as Markdown. The person who recorded it, or the workspace&apos;s owner,
        can delete it, which removes its audio, transcript and action items from the workspace.
      </p>
    ),
  },
  {
    q: "Why do I install it by hand?",
    a: (
      <p>
        Until Sylence is in the Chrome Web Store, it installs as an unpacked extension. The{" "}
        <a href="#/install">install page</a> walks through it in five steps. To update, download it again and replace
        the folder.
      </p>
    ),
  },
  {
    q: "Is it open source?",
    a: (
      <p>
        Yes. The extension, the page and the workspace logic are all on <Ext href={REPO_URL}>GitHub</Ext>. Questions and
        bug reports go to the <Ext href={ISSUES_URL}>issue tracker</Ext>.
      </p>
    ),
  },
];

function Faq() {
  return (
    <>
      <Head
        eyebrow="FAQ"
        title="Questions, answered"
        lede="How Sylence records, what Free and Cloud AI do, where your recordings live, and who can read them."
      />
      <div className="faq">
        {FAQ.map((item) => (
          <details key={item.q} className="faq-item">
            <summary>
              <span>{item.q}</span>
              <svg className="faq-chev" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="m6 9 6 6 6-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </summary>
            <div className="faq-a">{item.a}</div>
          </details>
        ))}
      </div>
    </>
  );
}

function Privacy() {
  return (
    <>
      <Head
        eyebrow="Privacy"
        title="Privacy policy"
        lede={`The short version: your recordings and transcripts are kept only in your own workspace, sealed in a secure enclave that only its members can read. Last updated ${UPDATED}.`}
      />
      <div className="prose">
        <p>
          Sylence is a browser extension and web page by Calimero that transcribes and analyzes calls you choose to
          record. This policy covers both, and the Cloud AI plan.
        </p>
        <h2>Audio</h2>
        <p>
          Sylence captures the audio of the tab you record and, if you allow it, your microphone. On the free plan the
          audio is turned into text on your device. With Cloud AI it is turned into text in the cloud. Either way, the
          audio is then saved with the transcript to your workspace, in a secure enclave, and is never shared with anyone
          outside it.
        </p>
        <h2>What is saved, and where</h2>
        <p>
          The audio, the transcript text, the speaker names the call page shows, the meeting&apos;s title, platform and
          link, any summary, notes and action items are saved to the Calimero workspace you chose, on your
          organization&apos;s Calimero nodes. Those nodes run in secure enclaves, which keep the data encrypted while it is
          stored and used. Who can read it is decided by your workspace&apos;s members and permissions.
        </p>
        <h2>Cloud AI</h2>
        <p>
          If you use Cloud AI, a call you ask it to work on is sent to the AI service that runs Cloud AI: the audio, to
          turn it into text, and the transcript, to write the summary, action items and notes. The results are saved to
          your workspace. Nothing is sent to Cloud AI unless you choose it, and nothing is sent for calls you
          don&apos;t ask it to work on.
        </p>
        <h2>Payments</h2>
        <p>
          Purchases are handled by our payment processor. Calimero does not see or store your card number. We keep a
          record of each purchase (the date, the amount, the calls bought and the account) and of the calls used, to show
          your balance and meet our legal and accounting obligations.
        </p>
        <h2>Shared excerpts</h2>
        <p>
          If you share lines from a meeting, the lines you selected (with the speaker names and minutes you chose to
          include, and the meeting&apos;s title, platform and date) are stored in your workspace and can be read by
          anyone with the link, without an account, until the share is stopped or expires. Nothing else from the meeting
          is included. Whoever shared it, the meeting&apos;s recorder or the workspace&apos;s owner can stop it at any
          time.
        </p>
        <h2>On your device</h2>
        <p>
          Your settings, your Calimero session and lines waiting to upload are kept in the extension&apos;s storage in
          your browser. On the free plan, the speech and notes models are kept in your browser&apos;s cache.
        </p>
        <h2>Third parties</h2>
        <p>
          On the free plan the models download from Hugging Face (huggingface.co), which sees your IP address and which
          file was downloaded, never audio or transcripts. The model runtime downloads from jsDelivr (cdn.jsdelivr.net),
          which sees the same. Cloud AI and payments are described above. Sylence has no ads
          and no analytics, and does not sell data.
        </p>
        <h2>Deleting data</h2>
        <p>
          Delete a meeting on the Sylence page to remove its audio, transcript and action items from the workspace.
          Removing the extension deletes everything it keeps in your browser.
        </p>
        <h2>Changes and contact</h2>
        <p>
          If this policy changes, the new version is posted here with a new date. Questions go to the{" "}
          <Ext href={ISSUES_URL}>Sylence issue tracker</Ext>.
        </p>
      </div>
    </>
  );
}

function Terms() {
  return (
    <>
      <Head
        eyebrow="Terms"
        title="Terms of service"
        lede={`The rules for using Sylence and buying Cloud AI calls, in plain language. Last updated ${UPDATED}.`}
      />
      <div className="prose">
        <h2>The service</h2>
        <p>
          Sylence is a browser extension and web page by Calimero Limited (&ldquo;Calimero&rdquo;), a company registered
          in the United Kingdom, that turns calls you record into transcripts, notes and action items, saved to a
          workspace on Calimero. By installing the extension, using the page or buying
          calls, you agree to these terms, the <a href="#/privacy">privacy policy</a> and the{" "}
          <a href="#/refunds">refund policy</a>.
        </p>
        <h2>Plans</h2>
        <p>
          The free plan runs on your own computer and has no charge. The Cloud AI plan is sold in packs of {PACK} for{" "}
          {PRICE}, plus any tax that applies where you live. A call is one meeting transcribed and analyzed by Cloud AI,
          whatever its length, one interview review or one comparison of candidates; re-running on the same content is
          free.
        </p>
        <h2 id="tax">Who sells Sylence, prices and tax</h2>
        <p>
          Sylence and Cloud AI calls are sold by Calimero Limited, a company registered in the United Kingdom. Prices are
          shown in US dollars and don&apos;t include VAT or other sales taxes. Any tax that applies is worked out from
          your billing address and added at checkout, where you see the full amount before you pay. If you buy for a
          business, you can add your VAT or tax number at checkout, and your receipt shows the tax charged.
        </p>
        <h2>Payment, no renewal</h2>
        <p>
          You pay for a pack once, when you buy it. Packs are not a subscription: nothing renews and you are never
          charged again unless you buy another pack. When your calls are used up, Cloud AI pauses until you buy more;
          the free plan and the meetings already in your workspace are not affected. Unused calls stay on your account.
          A price change applies to packs bought after it, never to calls you already have.
        </p>
        <h2>No refunds</h2>
        <p>
          All purchases are final and are not refunded, as set out in the <a href="#/refunds">refund policy</a>, except
          where the law where you live requires otherwise.
        </p>
        <h2>Recording other people</h2>
        <p>
          Recording a conversation can require the consent of everyone in it, depending on where you and they are. You
          are responsible for telling the people in your call that you are transcribing it and for getting any consent
          the law or your organization requires. Do not use Sylence to record anyone without permission.
        </p>
        <h2>Your content</h2>
        <p>
          Recordings, transcripts, summaries and action items belong to you and your organization. Calimero does not
          claim any rights to them. You are responsible for what you record and share in your workspace.
        </p>
        <h2>Acceptable use</h2>
        <p>
          Do not use Sylence to break the law, to infringe others&apos; rights, or to interfere with Calimero&apos;s
          network, Cloud AI or other people&apos;s use of them. Calimero may suspend Cloud AI for an account that does,
          or that disputes a payment it made.
        </p>
        <h2>Accuracy and availability</h2>
        <p>
          Transcripts, speaker names and AI-written notes can be wrong. Check anything important before you rely on it.
          Cloud AI may be unavailable at times, for maintenance or reasons outside our control; a call it can&apos;t
          finish goes back to your balance.
        </p>
        <h2>Open source and no warranty</h2>
        <p>
          The source code is published on <Ext href={REPO_URL}>GitHub</Ext> under its own license. Sylence is provided
          as is, without warranties of any kind, and to the extent the law allows, Calimero is not liable for any loss
          that comes from using it. Where the law allows a limit, Calimero&apos;s total liability is the amount you paid
          for calls in the twelve months before the claim.
        </p>
        <h2>Changes</h2>
        <p>
          Sylence and these terms may change. The current version is always on this page, with the date it was last
          updated. Questions go to the <Ext href={ISSUES_URL}>Sylence issue tracker</Ext>.
        </p>
      </div>
    </>
  );
}

function Refunds() {
  return (
    <>
      <Head
        eyebrow="Refunds"
        title="Refund policy"
        lede={`All purchases are final. Try the free plan first, and buy calls when you know you want them. Last updated ${UPDATED}.`}
      />
      <div className="prose">
        <h2>No refunds</h2>
        <p>
          Packs of Cloud AI calls are not refunded, in whole or in part, including for calls you have not used. Calls
          can&apos;t be exchanged for money or moved to another account.
        </p>
        <h2>A call that doesn&apos;t finish</h2>
        <p>
          If Cloud AI can&apos;t finish transcribing or analyzing a call, that call goes back to your balance
          automatically, so you can use it again.
        </p>
        <h2>Charged by mistake</h2>
        <p>
          If you were charged twice for one purchase, or charged for something you didn&apos;t buy, tell us and we will
          correct it.
        </p>
        <h2>Your rights</h2>
        <p>
          Nothing in this policy takes away a right to a refund that the law where you live gives you and that can&apos;t
          be waived.
        </p>
        <h2>Contact</h2>
        <p>
          Questions go to the <Ext href={ISSUES_URL}>Sylence issue tracker</Ext>.
        </p>
      </div>
    </>
  );
}
