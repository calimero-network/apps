import React from 'react';
import styled from 'styled-components';
import { Link } from 'react-router-dom';

import { tokens as t } from '../../theme';
import { useDesk } from '../../desk/DeskProvider';
import { ago, breached, clock, waiting } from '../../desk/format';
import type { Conversation } from '../../desk/types';
import AvatarGlyph from '../../components/AvatarGlyph';
import { IconChat, IconEye, IconShieldCheck, IconTicket } from '../../components/icons';
import { Pill } from './pills';

export interface ListItem {
  conversation: Conversation;
  /** A search hit's snippet, with the matched words in <b>. */
  snippet?: string;
}

/** A search snippet as React nodes: its <b> marks kept, any other markup dropped. */
function Snippet({ html }: { html: string }): React.ReactElement {
  const clean = html.replace(/<(?!\/?b>)[^>]*>/g, '');
  const parts = clean.split(/(<b>.*?<\/b>)/g);
  return (
    <>
      {parts.map((p, i) => (p.startsWith('<b>') ? <mark key={i}>{p.slice(3, -4)}</mark> : <React.Fragment key={i}>{p.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")}</React.Fragment>))}
    </>
  );
}

export default function ConversationList({
  title,
  items,
  activeId,
  hrefOf,
  loading,
  empty,
}: {
  title: string;
  items: ListItem[];
  activeId: string | null;
  hrefOf: (id: string) => string;
  loading: boolean;
  empty: React.ReactNode;
}): React.ReactElement {
  const { nameOf, othersOn, settings } = useDesk();
  return (
    <Column data-testid="conversation-list">
      <Head>
        <h2>{title}</h2>
        <span className="n">{items.length}</span>
      </Head>
      <Items>
        {items.length === 0 && !loading && <EmptyList>{empty}</EmptyList>}
        {items.map(({ conversation: c, snippet }) => {
          const name = c.requesterName || c.requesterEmail || 'Visitor';
          const viewers = othersOn(c.id).length;
          const late = breached(c);
          return (
            <Item
              key={c.id}
              to={hrefOf(c.id)}
              className={String(c.id) === String(activeId) ? 'on' : ''}
              data-conv={c.id}
              data-testid="conversation-item"
            >
              <div className="avatar">
                <AvatarGlyph seed={name} size="md" />
                {waiting(c) && <span className="waiting" title="Waiting for an agent" />}
              </div>
              <div className="body">
                <div className="l1">
                  <span className="name">{name}</span>
                  {c.verified && (
                    <span className="verified" title="Verified by your website">
                      <IconShieldCheck />
                    </span>
                  )}
                  {viewers > 0 && (
                    <span className="viewing" title="Other agents have it open">
                      <IconEye /> {viewers}
                    </span>
                  )}
                  <span className="t">{ago(c.updatedAt)}</span>
                </div>
                <div className="subj">
                  <span className="kind" title={c.kind === 'chat' ? 'Live chat' : 'Ticket'}>
                    {c.kind === 'chat' ? <IconChat size={12} /> : <IconTicket size={12} />}
                  </span>
                  {c.subject}
                </div>
                <div className="prev">
                  {snippet ? (
                    <Snippet html={snippet} />
                  ) : (
                    <>
                      {c.lastFrom === 'agent' ? <span className="you">{settings && c.assignee === settings.me ? 'You: ' : 'Agent: '}</span> : null}
                      {c.preview}
                    </>
                  )}
                </div>
                <div className="l3">
                  <Pill $tone={c.status}>{c.status}</Pill>
                  {c.priority !== 'normal' && <Pill $tone={c.priority}>{c.priority}</Pill>}
                  {late ? (
                    <Pill $tone="breach">SLA breached</Pill>
                  ) : c.dueAt !== '0' && c.status === 'open' ? (
                    <Pill title="First response due">due {clock(c.dueAt)}</Pill>
                  ) : null}
                  {c.assignee && <Pill title="Assignee">@{nameOf(c.assignee)}</Pill>}
                  {c.tags.map((tag) => (
                    <Pill key={tag}>#{tag}</Pill>
                  ))}
                </div>
              </div>
            </Item>
          );
        })}
      </Items>
    </Column>
  );
}

export const Column = styled.section`
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: ${t.color.glass};
  border: 1px solid ${t.color.edge};
  border-radius: ${t.radiusLg};
  box-shadow: ${t.shadow};
  overflow: hidden;
`;
const Head = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid ${t.color.border};
  h2 { font-size: 14px; font-weight: 650; letter-spacing: -0.01em; }
  .n {
    font-size: 11px;
    font-weight: 650;
    color: ${t.color.text3};
    background: ${t.color.raised2};
    border-radius: 999px;
    padding: 1px 8px;
  }
`;
const Items = styled.div`
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
`;
const EmptyList = styled.div`
  padding: 40px 18px;
  text-align: center;
  color: ${t.color.text3};
  font-size: 13px;
  line-height: 1.6;
  strong { display: block; color: ${t.color.text}; font-size: 14px; margin-bottom: 4px; }
`;
const Item = styled(Link)`
  display: flex;
  gap: 10px;
  padding: 10px 10px 10px 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  color: ${t.color.text};
  transition: background 120ms ease-out;
  &:hover { background: ${t.color.hover}; }
  &.on {
    background: ${t.color.panel};
    border-color: ${t.color.border};
    box-shadow: ${t.shadowCard};
  }
  .avatar { position: relative; padding-top: 1px; }
  .waiting {
    position: absolute;
    top: -1px;
    right: -2px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: ${t.color.accentText};
    border: 2px solid ${t.color.panel};
  }
  .body { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; }
  .l1 { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .name { font-weight: 650; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .verified { color: ${t.color.done}; display: inline-flex; }
  .viewing {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 11px;
    color: ${t.color.accentText};
    font-weight: 600;
  }
  .t { margin-left: auto; font-size: 11.5px; color: ${t.color.text3}; flex: 0 0 auto; font-variant-numeric: tabular-nums; }
  .subj {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 550;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kind { color: ${t.color.text3}; display: inline-flex; flex: 0 0 auto; }
  .prev {
    font-size: 12.5px;
    color: ${t.color.text2};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    mark { background: ${t.color.accentDim}; color: ${t.color.text}; border-radius: 3px; padding: 0 2px; }
  }
  .you { color: ${t.color.text3}; }
  .l3 { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
`;
