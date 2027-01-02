/**
 * What a new desk shows where a conversation would be: the few steps between an empty desk
 * and a website whose customers can write in, each one click away.
 */
import React from 'react';
import styled from 'styled-components';
import { Link } from 'react-router-dom';

import { tokens as t } from '../../theme';
import { APP_ROUTE, PRODUCT_NAME } from '../../config';
import { useDesk, useDeskView } from '../../desk/DeskProvider';
import type { Article } from '../../desk/types';
import { IconBook, IconCheck, IconCode, IconTicket, IconUser, IconUsers } from '../../components/icons';
import { Button } from '../../components/ui';
import { useAppCtx } from './appContext';

export default function GetStarted(): React.ReactElement {
  const { available, setAvailable, settings } = useDesk();
  const { openNewTicket, openInvite, workspace } = useAppCtx();
  const articles = useDeskView<Article[]>('articles', {});
  const hasArticle = (articles.data?.length ?? 0) > 0;
  const named = Boolean(settings && settings.names[settings.me]);
  const agents = workspace?.members.length ?? 1;

  const steps: {
    done: boolean;
    icon: React.ReactElement;
    title: string;
    body: string;
    action: React.ReactNode;
  }[] = [
    {
      done: false,
      icon: <IconCode />,
      title: 'Put the chat widget on your website',
      body: 'Create a public link and paste one script tag. Customers chat, open tickets and search your help center from it.',
      action: (
        <Button as={Link} to={`${APP_ROUTE}/settings#embed`} $small $variant="primary">
          Get the embed code
        </Button>
      ),
    },
    {
      done: hasArticle,
      icon: <IconBook />,
      title: 'Write your first help article',
      body: 'Published articles show in the widget’s help center, and are suggested to customers while they write and to you beside every conversation.',
      action: (
        <Button as={Link} to={`${APP_ROUTE}/kb/new`} $small>
          New article
        </Button>
      ),
    },
    {
      done: available,
      icon: <IconUser />,
      title: named ? 'Take new chats' : 'Take new chats, under your name',
      body: 'New chats go round robin to the agents who are available. Customers see your name on your replies.',
      action: available ? (
        <span className="ok">You are available</span>
      ) : (
        <Button $small type="button" onClick={() => void setAvailable(true)} data-testid="get-started-available">
          Mark me available
        </Button>
      ),
    },
    ...(openInvite
      ? [
          {
            done: agents > 1,
            icon: <IconUsers />,
            title: 'Invite your team',
            body: 'Agents join with a passkey from an invite link. Everyone in the organization works the same inbox.',
            action: (
              <Button $small type="button" onClick={openInvite}>
                Invite agents
              </Button>
            ),
          },
        ]
      : []),
    {
      done: false,
      icon: <IconTicket />,
      title: 'Try it with a test ticket',
      body: 'For a customer who reached you by phone or email. It lands in this inbox like any other conversation.',
      action: (
        <Button $small type="button" onClick={openNewTicket}>
          New ticket
        </Button>
      ),
    },
  ];
  const done = steps.filter((s) => s.done).length;

  return (
    <Wrap className="wide" data-testid="get-started">
      <div className="inner">
        <span className="eyebrow">Get started</span>
        <h2>Your desk is ready</h2>
        <p className="lede">
          {PRODUCT_NAME} keeps every conversation inside attested nodes: your host never reads your customers’ messages.
          A few steps and customers can write in.
        </p>
        <div className="progress" aria-label={`${done} of ${steps.length} done`}>
          <span style={{ width: `${(100 * done) / steps.length}%` }} />
        </div>
        <ol>
          {steps.map((s) => (
            <li key={s.title} className={s.done ? 'done' : ''}>
              <span className="ico">{s.done ? <IconCheck /> : s.icon}</span>
              <div className="txt">
                <b>{s.title}</b>
                <span>{s.body}</span>
              </div>
              <div className="act">{s.action}</div>
            </li>
          ))}
        </ol>
      </div>
    </Wrap>
  );
}

const Wrap = styled.div`
  min-height: 0;
  overflow-y: auto;
  background: ${t.color.panel};
  border: 1px solid ${t.color.edge};
  border-radius: ${t.radiusLg};
  box-shadow: ${t.shadow};
  .inner { max-width: 680px; margin: 0 auto; padding: 36px 32px 32px; }
  .eyebrow {
    font-family: ${t.font.mono};
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: ${t.color.accentText};
  }
  h2 { font-size: 24px; font-weight: 700; letter-spacing: -0.035em; margin: 6px 0 8px; }
  .lede { font-size: 13.5px; color: ${t.color.text2}; line-height: 1.6; margin-bottom: 18px; }
  .progress { height: 6px; border-radius: 999px; background: ${t.color.raised2}; overflow: hidden; margin-bottom: 18px; }
  .progress span { display: block; height: 100%; background: ${t.color.accent}; border-radius: 999px; transition: width 300ms ease-out; }
  ol { list-style: none; display: flex; flex-direction: column; gap: 10px; }
  li {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px 16px;
    border: 1px solid ${t.color.border};
    border-radius: 12px;
    background: ${t.color.raised};
  }
  li.done { background: ${t.color.raised2}; }
  li.done .txt b { color: ${t.color.text2}; text-decoration: line-through; text-decoration-color: ${t.color.text3}; }
  .ico {
    flex: 0 0 auto;
    width: 36px;
    height: 36px;
    display: grid;
    place-items: center;
    border-radius: 10px;
    color: ${t.color.accentText};
    background: ${t.color.accentDim};
  }
  li.done .ico { color: ${t.color.done}; background: ${t.color.goodBg}; }
  .txt { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .txt b { font-size: 13.5px; font-weight: 650; }
  .txt span { font-size: 12.5px; color: ${t.color.text2}; line-height: 1.5; }
  .act { flex: 0 0 auto; }
  .ok { font-size: 12px; font-weight: 600; color: ${t.color.done}; }
  @media (max-width: 720px) {
    .inner { padding: 24px 16px; }
    li { flex-wrap: wrap; }
  }
`;
