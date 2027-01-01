/**
 * The inbox: the views' list, the open conversation, and the details beside it (suggested
 * answers, the customer, tags). `/app/inbox/:view/:id`, and `/app/search?q=` for search.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { tokens as t } from '../../theme';
import { APP_ROUTE } from '../../config';
import { useDesk, useDeskView } from '../../desk/DeskProvider';
import { VIEWS, isView } from '../../desk/format';
import type { Customer, CustomerConversation, Inbox, SearchHit, Suggestion, Thread } from '../../desk/types';
import { useAppCtx } from './appContext';
import ConversationList, { type ListItem } from './ConversationList';
import ConversationPane from './ConversationPane';
import DetailsPanel from './DetailsPanel';
import GetStarted from './GetStarted';
import { IconInbox } from '../../components/icons';

export default function InboxPage({ search = false }: { search?: boolean }): React.ReactElement {
  const { view: viewParam = 'open', id: idParam } = useParams();
  const [params] = useSearchParams();
  const q = search ? (params.get('q') ?? '') : '';
  if (!search && !isView(viewParam)) return <Navigate to={`${APP_ROUTE}/inbox/open`} replace />;
  return <Inbox view={search ? 'search' : viewParam} id={idParam ?? (search ? params.get('id') : null) ?? null} q={q} />;
}

function Inbox({ view, id, q }: { view: string; id: string | null; q: string }): React.ReactElement {
  const desk = useDesk();
  const { be, settings, counts, nameOf, publishHere, setCurrent, setTyping, typingPing, refresh } = desk;
  const { devAccounts, workspace, openNewTicket } = useAppCtx();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  // `?new=1` (the old console's `#/new`) opens New ticket.
  useEffect(() => {
    if (params.get('new') === '1') {
      openNewTicket();
      navigate(`${APP_ROUTE}/inbox/${view === 'search' ? 'open' : view}`, { replace: true });
    }
  }, [params, openNewTicket, navigate, view]);

  const inbox = useDeskView<Inbox>(view === 'search' ? null : 'inbox', { filter: view, cursor: null });
  const hits = useDeskView<SearchHit[]>(view === 'search' && q ? 'search' : null, { text: q });
  const items: ListItem[] = useMemo(
    () =>
      view === 'search'
        ? (hits.data ?? []).map((h) => ({ conversation: h.conversation, snippet: h.snippet }))
        : (inbox.data?.conversations ?? []).map((c) => ({ conversation: c })),
    [view, hits.data, inbox.data],
  );

  const thread = useDeskView<Thread>(id ? 'conversation' : null, { id });
  const suggestions = useDeskView<Suggestion[]>(id ? 'suggest' : null, { id });
  const requester = thread.data && String(thread.data.conversation.id) === String(id) ? thread.data.conversation.requester : null;
  const customer = useDeskView<[Customer | null, CustomerConversation[]]>(
    requester && !requester.startsWith('agent:') ? 'customer' : null,
    { key: requester },
  );

  // This console is on `id`: other agents see it, and live events about it redraw it.
  useEffect(() => {
    setCurrent(id);
    publishHere(id, null);
    return () => setCurrent(null);
  }, [id, setCurrent, publishHere]);
  useEffect(() => {
    if (thread.data) setTyping(thread.data.conversation.id, thread.data.typing);
  }, [thread.data, setTyping]);
  // Someone typed in this conversation: read who.
  useEffect(() => {
    if (!typingPing || !id) return;
    be.view<Thread>('conversation', { id })
      .then((r) => setTyping(r.conversation.id, r.typing))
      .catch(() => {});
  }, [typingPing, id, be, setTyping]);

  // The reply being written, per conversation: a live redraw keeps it, another conversation starts empty.
  const drafts = useRef(new Map<string, { draft: string; note: boolean; files: File[] }>());
  const cur = (id && drafts.current.get(id)) || { draft: '', note: false, files: [] };
  const [, rerender] = useState(0);
  const put = useCallback(
    (patch: Partial<{ draft: string; note: boolean; files: File[] }>) => {
      if (!id) return;
      const prev = drafts.current.get(id) ?? { draft: '', note: false, files: [] };
      drafts.current.set(id, { ...prev, ...patch });
      rerender((n) => n + 1);
    },
    [id],
  );
  const composer = {
    draft: cur.draft,
    setDraft: (v: string | ((p: string) => string)) => {
      const prev = (id && drafts.current.get(id)?.draft) || '';
      put({ draft: typeof v === 'function' ? v(prev) : v });
    },
    note: cur.note,
    setNote: (note: boolean) => put({ note }),
    files: cur.files,
    setFiles: (files: File[]) => put({ files }),
  };

  const agentOptions = useMemo(() => {
    const me = settings?.me ?? '';
    const accounts = devAccounts
      ? devAccounts.map((a) => a.account)
      : [...new Set([me, ...(workspace?.members ?? []), ...(settings?.available ?? []), thread.data?.conversation.assignee].filter(Boolean) as string[])];
    return [
      { value: '', label: 'Unassigned' },
      ...accounts.map((a) => ({ value: a, label: a === me ? `${nameOf(a)} (me)` : nameOf(a) })),
    ];
  }, [settings, devAccounts, workspace?.members, thread.data, nameOf]);

  const hrefOf = (cid: string) => (view === 'search' ? `${APP_ROUTE}/search?q=${encodeURIComponent(q)}&id=${cid}` : `${APP_ROUTE}/inbox/${view}/${cid}`);

  // The list is read again once this page has left the deleted conversation, so nothing asks for it.
  const left = useRef(false);
  useEffect(() => {
    if (!left.current) return;
    left.current = false;
    refresh();
  }, [id, refresh]);
  const onDeleted = () => {
    left.current = true;
    if (id) drafts.current.delete(id);
    navigate(view === 'search' ? `${APP_ROUTE}/search?q=${encodeURIComponent(q)}` : `${APP_ROUTE}/inbox/${view}`, { replace: true });
  };

  const title = view === 'search' ? `Results for “${q}”` : (VIEWS.find(([v]) => v === view)?.[1] ?? 'Inbox');
  // The desk has no conversation at all (its counts have answered, and every status is zero).
  const statuses = Object.entries(counts).filter(([k]) => ['open', 'pending', 'solved', 'closed'].includes(k));
  const nothingYet = statuses.length > 0 && statuses.every(([, n]) => n === 0);
  const listLoading = view === 'search' ? hits.loading : inbox.loading;

  const gone = thread.error === 'NoSuchConversation';
  const showThread = id && !gone && thread.data && String(thread.data.conversation.id) === String(id);

  return (
    <Grid $hasConv={Boolean(id)} data-testid="inbox">
      <ConversationList
        title={title}
        items={items}
        activeId={id}
        hrefOf={hrefOf}
        loading={listLoading}
        empty={
          view === 'search' ? (
            <>
              <strong>No matches</strong>Search finds conversations holding every word, the last as a prefix.
            </>
          ) : nothingYet ? (
            <>
              <strong>No conversations yet</strong>They appear here, live, as customers write in.
            </>
          ) : (
            <>
              <strong>Inbox zero</strong>Nothing in this view.
            </>
          )
        }
      />
      {showThread && thread.data ? (
        <>
          <ConversationPane thread={thread.data} composer={composer} agentOptions={agentOptions} onSent={refresh} onDeleted={onDeleted} />
          <DetailsPanel
            thread={thread.data}
            suggestions={suggestions.data ?? []}
            customer={customer.data}
            onDraft={(text) => composer.setDraft((p) => (p ? `${p}\n\n${text}` : text))}
          />
        </>
      ) : id && thread.error ? (
        <Placeholder className="wide">
          <div>
            <strong>{gone ? 'This conversation is not here' : 'This conversation could not be opened'}</strong>
            {gone ? 'It may have been deleted.' : thread.error}
          </div>
        </Placeholder>
      ) : id ? (
        <Placeholder className="wide" />
      ) : nothingYet && view !== 'search' ? (
        <GetStarted />
      ) : (
        <Placeholder className="wide">
          <div>
            <span className="ico">
              <IconInbox size={22} />
            </span>
            <strong>Pick a conversation</strong>
            New ones appear live as customers write in.
          </div>
        </Placeholder>
      )}
    </Grid>
  );
}

const Grid = styled.div<{ $hasConv: boolean }>`
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(280px, 340px) minmax(0, 1fr) minmax(250px, 300px);
  gap: 12px;
  padding: 12px 16px 16px;
  > .wide { grid-column: span 2; }
  @media (max-width: 1280px) {
    grid-template-columns: minmax(260px, 320px) minmax(0, 1fr);
    > [data-testid='details'] { display: none; }
    > .wide { grid-column: span 1; }
  }
  @media (max-width: 720px) {
    grid-template-columns: minmax(0, 1fr);
    padding: 10px;
    > [data-testid='conversation-list'] { display: ${({ $hasConv }) => ($hasConv ? 'none' : 'flex')}; }
    > [data-testid='conversation'], > .wide { display: ${({ $hasConv }) => ($hasConv ? 'flex' : 'none')}; }
  }
`;
const Placeholder = styled.div`
  display: grid;
  place-items: center;
  min-height: 0;
  background: ${t.color.glass};
  border: 1px solid ${t.color.edge};
  border-radius: ${t.radiusLg};
  color: ${t.color.text3};
  font-size: 13px;
  text-align: center;
  line-height: 1.6;
  > div { max-width: 320px; padding: 24px; }
  strong { display: block; color: ${t.color.text}; font-size: 15px; font-weight: 650; margin-bottom: 4px; }
  .ico {
    display: inline-grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 12px;
    margin-bottom: 12px;
    color: ${t.color.accentText};
    background: ${t.color.accentDim};
  }
`;
