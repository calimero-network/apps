import { MAX_RULE, MAX_RULES } from "../contract";
import { useId, useState } from "react";
import type { Feed } from "../useFeed";
import type { RuleProposalView, RuleView } from "../hyperfeedTypes";
import { DEFAULT_LANGUAGE, LANGUAGES, languageOf, languageRule } from "../language";


/** Rules to start from, offered while you have none of your own. */
const EXAMPLE_RULES = [
  "Never push to main: open a PR instead",
  "Ask me before messaging anyone new",
  "Keep answers short",
];

/**
 * Settings → Rules: the language your agents answer in, then your general
 * rules, short lines every agent keeps to on every turn, then rules for one
 * agent only, which it keeps on top of those. Only you add or remove them;
 * one your agent suggests after you corrected it waits here with one-tap
 * Approve, which adds it as yours. The language is a standing rule in a fixed
 * wording (see language.ts), shown as a picker rather than in the list.
 */
export function RulesSection({ feed }: { feed: Feed }) {
  const rules = feed.settings?.rules ?? [];
  const suggested = feed.settings?.rule_proposals ?? [];
  const spoken = rules.filter((r) => languageOf(r.text) !== null);
  const others = rules.filter((r) => languageOf(r.text) === null);
  return (
    <div className="rules-page">
      <LanguageRule feed={feed} spoken={spoken} />
      {suggested.length > 0 && (
        <section className="panel" aria-labelledby="h-suggested">
          <div className="panel-head">
            <h2 id="h-suggested">Suggested by your agent</h2>
            <span className="pill pill-wait">{suggested.length} waiting</span>
          </div>
          <p className="muted">Your agent suggests these after you corrected it. Nothing changes until you approve one.</p>
          <ul className="rule-suggestions" aria-label="Rules your agent suggests">
            {suggested.map((p) => (
              <RuleSuggestion key={p.id} proposal={p} feed={feed} />
            ))}
          </ul>
        </section>
      )}
      <StandingRules feed={feed} rules={others} total={rules.length} />
      {feed.addAgentRule && Array.isArray(feed.settings?.agent_rules) && <AgentRules feed={feed} general={others.length} />}
    </div>
  );
}

/** The language your agent answers in: English until you pick another. */
function LanguageRule({ feed, spoken }: { feed: Feed; spoken: RuleView[] }) {
  const id = useId();
  const [picking, setPicking] = useState<string | null>(null);
  // Two language rules (one approved from a suggestion on top of yours): the newest wins.
  const newest = spoken[spoken.length - 1];
  const set = newest ? languageOf(newest.text) : null;
  const shown = picking ?? set ?? DEFAULT_LANGUAGE;
  const options = LANGUAGES.some((l) => l.name === shown) ? LANGUAGES : [...LANGUAGES, { name: shown, native: shown }];
  const pick = async (language: string) => {
    if (language === set && spoken.length === 1) return;
    setPicking(language);
    try {
      // Removed first, so a feed at its limit of rules can still change language.
      for (const r of spoken) await feed.removeRule(r.id);
      await feed.addRule(languageRule(language));
    } finally {
      setPicking(null);
    }
  };
  return (
    <section className="panel rules-language" aria-labelledby="h-language">
      <div className="panel-head">
        <h2 id="h-language">Language</h2>
        {!set && <span className="pill">Default</span>}
      </div>
      <p className="muted">Your agent answers in this language, unless you write to it in another.</p>
      <div className="language-pick">
        <label htmlFor={`${id}-language`}>Answers in</label>
        <select
          id={`${id}-language`}
          value={shown}
          disabled={feed.busy || picking !== null}
          onChange={(e) => void pick(e.target.value)}
        >
          {options.map((l) => (
            <option key={l.name} value={l.name}>
              {l.native === l.name ? l.name : `${l.name} · ${l.native}`}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

/** Your general rules besides the language: every agent keeps each on every turn. */
function StandingRules({ feed, rules, total }: { feed: Feed; rules: RuleView[]; total: number }) {
  return (
    <section className="panel" aria-labelledby="h-rules">
      <div className="panel-head">
        <h2 id="h-rules">General rules</h2>
        {total > MAX_RULES - 5 && (
          <span className="muted small-text" title="The language counts as one">
            {total} of {MAX_RULES} used
          </span>
        )}
      </div>
      <p className="muted">
        Short lines every agent keeps to on every turn, whatever it is doing. Only you can change them.
      </p>
      <RuleEditor
        rules={rules}
        full={total >= MAX_RULES}
        busy={feed.busy}
        listLabel="Your general rules"
        empty="No rules yet. Add one every agent should always keep to, or start from one of these:"
        examples={EXAMPLE_RULES}
        onAdd={feed.addRule}
        onRemove={feed.removeRule}
      />
    </section>
  );
}

/**
 * Rules for one agent only: it keeps your general rules first, then these.
 * Pick the agent by the name it reports in; any agent that reported in, said
 * what it reaches, works in an app or already has rules is offered.
 */
function AgentRules({ feed, general }: { feed: Feed; general: number }) {
  const id = useId();
  const settings = feed.settings!;
  const all = settings.agent_rules ?? [];
  const agents = [
    ...new Set([
      ...settings.agents.map((a) => a.name),
      ...(settings.reach ?? []).map((r) => r.agent),
      ...(settings.assignments ?? []).map((a) => a.agent),
      ...all.map((r) => r.agent),
    ]),
  ].filter(Boolean);
  const [picked, setPicked] = useState<string | null>(null);
  const agent = picked !== null && agents.includes(picked) ? picked : (agents[0] ?? "");
  const mine = all.filter((r) => r.agent === agent);
  return (
    <section className="panel" aria-labelledby="h-agent-rules">
      <div className="panel-head">
        <h2 id="h-agent-rules">Rules for one agent</h2>
      </div>
      <p className="muted">
        Lines only this agent keeps to, on top of your language and general rules. Only you can change them.
      </p>
      {agents.length === 0 ? (
        <p className="muted">No agent has reported in yet. Connect one in Agents, then give it its own rules here.</p>
      ) : (
        <>
          <div className="language-pick">
            <label htmlFor={`${id}-agent`}>Agent</label>
            <select id={`${id}-agent`} value={agent} onChange={(e) => setPicked(e.target.value)}>
              {agents.map((a) => (
                <option key={a} value={a}>
                  {a}
                  {all.some((r) => r.agent === a) ? ` · ${all.filter((r) => r.agent === a).length}` : ""}
                </option>
              ))}
            </select>
          </div>
          <p className="muted small-text">
            {general === 0
              ? `${agent} also answers in your language.`
              : `${agent} also keeps your language and ${general} general ${general === 1 ? "rule" : "rules"}.`}
          </p>
          <RuleEditor
            key={agent}
            rules={mine}
            full={mine.length >= MAX_RULES}
            busy={feed.busy}
            listLabel={`Rules for ${agent}`}
            empty={`No rules for ${agent} yet.`}
            onAdd={(text) => feed.addAgentRule!(agent, text)}
            onRemove={(rid) => feed.removeAgentRule!(rid)}
          />
        </>
      )}
    </section>
  );
}

/** A list of rules, each on its own line with Remove, and a field to add one. */
function RuleEditor({
  rules,
  full,
  busy,
  listLabel,
  empty,
  examples = [],
  onAdd,
  onRemove,
}: {
  rules: { id: string; text: string }[];
  full: boolean;
  busy: boolean;
  listLabel: string;
  empty: string;
  examples?: string[];
  onAdd: (text: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const add = async () => {
    const t = text.trim();
    if (!t) return;
    await onAdd(t);
    setText("");
  };
  return (
    <>
      {rules.length === 0 ? (
        <div className="rules-empty">
          <p className="muted">{empty}</p>
          {examples.length > 0 && (
            <div className="rule-examples">
              {examples.map((e) => (
                <button key={e} type="button" className="chip" onClick={() => setText(e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <ol className="rule-list" aria-label={listLabel}>
          {rules.map((r, i) => (
            <li key={r.id} className="rule-item">
              <span className="rule-n" aria-hidden="true">
                {i + 1}
              </span>
              <span className="rule-text">{r.text}</span>
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                aria-label={`Remove "${r.text}"`}
                onClick={() => void onRemove(r.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ol>
      )}
      <form
        className="rule-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label htmlFor={`${id}-rule`} className="sr-only">
          New rule
        </label>
        <input
          id={`${id}-rule`}
          value={text}
          maxLength={MAX_RULE}
          placeholder={full ? "You have the most rules this holds: remove one first" : "Add a rule, like \"Never push to main\""}
          disabled={full}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="primary small" disabled={busy || full || !text.trim()}>
          Add
        </button>
      </form>
      {text.length > MAX_RULE - 40 && (
        <p className="muted small-text">
          {text.length} of {MAX_RULE} characters
        </p>
      )}
    </>
  );
}

/** A rule your agent suggested: one tap adds it as your own, or dismisses it. */
export function RuleSuggestion({ proposal, feed }: { proposal: RuleProposalView; feed: Feed }) {
  return (
    <li className="rule-suggestion" aria-label={`Suggested rule: ${proposal.text}`}>
      <span className="rule-suggestion-head">Your agent suggests a rule</span>
      <strong>{proposal.text}</strong>
      {proposal.why && <span className="muted small-text">{proposal.why}</span>}
      <div className="actions">
        <button type="button" className="primary small" disabled={feed.busy} onClick={() => void feed.approveRule(proposal.id)}>
          Approve
        </button>
        <button type="button" className="ghost small" disabled={feed.busy} onClick={() => void feed.dismissRule(proposal.id)}>
          Dismiss
        </button>
      </div>
    </li>
  );
}
