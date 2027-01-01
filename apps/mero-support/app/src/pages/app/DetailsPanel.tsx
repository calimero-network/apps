import React, { useEffect, useState } from 'react';
import styled from 'styled-components';
import { Link } from 'react-router-dom';
import { useToast } from '@calimero-network/mero-design';

import { tokens as t } from '../../theme';
import { APP_ROUTE } from '../../config';
import { useDesk } from '../../desk/DeskProvider';
import { ago, breached, when } from '../../desk/format';
import type { Customer, CustomerConversation, Suggestion, Thread } from '../../desk/types';
import { IconShieldCheck, IconSpark } from '../../components/icons';
import { Button } from '../../components/ui';
import { Column } from './ConversationList';
import { Pill } from './pills';

export default function DetailsPanel({
  thread,
  suggestions,
  customer,
  onDraft,
}: {
  thread: Thread;
  suggestions: Suggestion[];
  customer: [Customer | null, CustomerConversation[]] | null;
  /** Adds text to the reply being written. */
  onDraft: (text: string) => void;
}): React.ReactElement {
  const { be, refresh } = useDesk();
  const toast = useToast();
  const c = thread.conversation;
  const cv = customer?.[0] ?? null;
  const others = (customer?.[1] ?? []).filter((o) => String(o.id) !== String(c.id));
  const [tags, setTags] = useState(c.tags.join(', '));
  useEffect(() => setTags(c.tags.join(', ')), [c.id, c.tags]);

  const saveTags = async () => {
    const next = tags.split(',').map((s) => s.trim()).filter(Boolean);
    if (next.join(',') === c.tags.join(',')) return;
    try {
      await be.call('setTags', { id: String(c.id), tags: next });
      refresh();
    } catch (e) {
      toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) });
    }
  };

  const firstReply =
    c.firstResponseAt !== '0'
      ? `${Math.round((Number(c.firstResponseAt) - Number(c.createdAt)) / 60000)} min`
      : null;

  return (
    <Panel data-testid="details">
      <Section>
        <h3>
          <IconSpark /> Suggested answers
        </h3>
        {suggestions.length ? (
          <div className="sugg">
            {suggestions.map((s) => (
              <div className="s" key={s.article.id} data-testid="suggestion">
                <div className="st">
                  <b>{s.article.title}</b>
                  {!s.article.published && <Pill>draft</Pill>}
                </div>
                <div className="why">matches {s.matched.map((w, i) => <i key={w}>{i ? ', ' : ''}{w}</i>)}</div>
                <div className="sb">
                  <Button $small type="button" onClick={() => onDraft(s.article.body)}>
                    Use as draft
                  </Button>
                  {s.article.published && (
                    <Button
                      $small
                      $variant="quiet"
                      type="button"
                      onClick={() => onDraft(`This article should help: ${s.article.title} [article:${s.article.id}]`)}
                    >
                      Send the article
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">
            Nothing in the knowledge base matches the customer's latest message. <Link to={`${APP_ROUTE}/kb/new`}>Write an article</Link>
          </p>
        )}
      </Section>

      <Section>
        <h3>Customer</h3>
        <dl className="kv">
          <dt>Name</dt>
          <dd>{c.requesterName || '—'}</dd>
          <dt>Email</dt>
          <dd>{c.requesterEmail || '—'}</dd>
          {cv ? (
            <>
              <dt>Identity</dt>
              <dd>
                {cv.verified ? (
                  <Pill $tone="verified">
                    <IconShieldCheck size={11} /> verified{cv.userId ? ` · ${cv.userId}` : ''}
                  </Pill>
                ) : (
                  <span className="muted">{c.requesterName || c.requesterEmail ? 'not verified: name and email as the visitor gave them' : 'not verified'}</span>
                )}
              </dd>
              <dt>First seen</dt>
              <dd>{when(cv.firstSeen)}</dd>
              <dt>Last seen</dt>
              <dd>{ago(cv.lastSeen) === 'now' ? 'just now' : `${ago(cv.lastSeen)} ago`}</dd>
            </>
          ) : (
            <>
              <dt>Source</dt>
              <dd>created by an agent</dd>
            </>
          )}
        </dl>
      </Section>

      <Section>
        <h3>Conversation</h3>
        <dl className="kv">
          <dt>Channel</dt>
          <dd>{c.kind === 'chat' ? 'Live chat' : 'Ticket'}</dd>
          <dt>Created</dt>
          <dd>{when(c.createdAt)}</dd>
          <dt>First reply</dt>
          <dd>
            {firstReply ?? (breached(c) ? <Pill $tone="breach">overdue</Pill> : c.dueAt !== '0' ? `due ${when(c.dueAt)}` : '—')}
          </dd>
        </dl>
      </Section>

      <Section>
        <h3>Tags</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveTags();
          }}
        >
          <input
            className="tags"
            data-testid="tags"
            value={tags}
            placeholder="billing, bug"
            onChange={(e) => setTags(e.target.value)}
            onBlur={() => void saveTags()}
          />
        </form>
      </Section>

      {others.length > 0 && (
        <Section>
          <h3>Other conversations</h3>
          <ul className="others">
            {others.map((o) => (
              <li key={o.id}>
                <Link to={`${APP_ROUTE}/inbox/all/${o.id}`}>
                  <span className="os">
                    #{o.id} {o.subject}
                  </span>
                  <Pill $tone={o.status}>{o.status}</Pill>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Panel>
  );
}

const Panel = styled(Column)`
  overflow-y: auto;
  padding: 4px 0;
`;
const Section = styled.section`
  padding: 12px 16px 14px;
  & + & { border-top: 1px solid ${t.color.border}; }
  h3 {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    font-weight: 650;
    color: ${t.color.text3};
    margin-bottom: 10px;
    svg { color: ${t.color.accentText}; }
  }
  .muted { color: ${t.color.text3}; font-size: 12.5px; line-height: 1.5; }
  .muted a { color: ${t.color.accentText}; font-weight: 600; }
  .sugg { display: flex; flex-direction: column; gap: 8px; }
  .s {
    background: ${t.color.panel};
    border: 1px solid ${t.color.border};
    border-radius: 10px;
    padding: 10px 12px;
  }
  .st { display: flex; align-items: center; gap: 6px; font-size: 13px; }
  .why { font-size: 11.5px; color: ${t.color.text3}; margin: 3px 0 8px; }
  .sb { display: flex; gap: 6px; flex-wrap: wrap; }
  .kv {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 6px 10px;
    font-size: 12.5px;
    dt { color: ${t.color.text3}; }
    dd { color: ${t.color.text}; overflow: hidden; text-overflow: ellipsis; }
  }
  .tags {
    width: 100%;
    font: inherit;
    font-size: 12.5px;
    color: ${t.color.text};
    background: ${t.color.raised};
    border: 1px solid ${t.color.borderStrong};
    border-radius: ${t.radius};
    padding: 7px 10px;
    outline: none;
    &:focus { border-color: ${t.color.accentBorder}; box-shadow: 0 0 0 3px ${t.focus}; }
  }
  .others { list-style: none; display: flex; flex-direction: column; gap: 4px; }
  .others a {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    padding: 5px 6px;
    border-radius: 6px;
    &:hover { background: ${t.color.hover}; }
  }
  .os { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;
