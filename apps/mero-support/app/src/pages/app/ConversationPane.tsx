import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import styled, { keyframes } from 'styled-components';
import { useToast } from '@calimero-network/mero-design';

import { SelectMenu, AvatarGlyph } from '@calimero-apps/workspace';
import { tokens as t } from '../../theme';
import { useDesk } from '../../desk/DeskProvider';
import { when } from '../../desk/format';
import type { Attachment, Thread } from '../../desk/types';
import { size } from '../../shared/util';
import { IconEye, IconFile, IconLock, IconPaperclip, IconTrash, IconX } from '../../components/icons';
import { Button } from '../../components/ui';
import { Column } from './ConversationList';

const MAX_AGENT_FILE = 16 * 1048576;

/** Object URLs of attachments this page already downloaded: "desk/id/seq/n" -> URL. */
const urls = new Map<string, string>();

function useAttachmentUrl(desk: string, key: string, mime: string, load: boolean): string | null {
  const { be } = useDesk();
  const full = `${desk}/${key}`;
  const [url, setUrl] = useState<string | null>(urls.get(full) ?? null);
  useEffect(() => {
    if (!load || urls.has(full)) return;
    let live = true;
    const [id, seq, n] = key.split('/');
    be.file('attachment', { id, seq, n }, mime)
      .then((blob) => {
        const u = URL.createObjectURL(blob);
        urls.set(full, u);
        if (live) setUrl(u);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [be, full, key, mime, load]);
  return url;
}

function AttachmentView({ convId, seq, a }: { convId: string; seq: string; a: Attachment }): React.ReactElement {
  const { be } = useDesk();
  const toast = useToast();
  const key = `${convId}/${seq}/${a.n}`;
  const url = useAttachmentUrl(be.desk, key, a.mime, a.image);
  const download = async () => {
    try {
      let u = urls.get(`${be.desk}/${key}`);
      if (!u) {
        u = URL.createObjectURL(await be.file('attachment', { id: convId, seq, n: a.n }, a.mime));
        urls.set(`${be.desk}/${key}`, u);
      }
      const link = document.createElement('a');
      link.href = u;
      link.download = a.name;
      document.body.append(link);
      link.click();
      link.remove();
    } catch (e) {
      toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) });
    }
  };
  if (a.image) {
    return (
      <button type="button" className="att img" onClick={() => void download()} title={a.name} data-att={key}>
        {url ? <img src={url} alt={a.name} /> : <span className="ph">{a.name}</span>}
      </button>
    );
  }
  return (
    <button type="button" className="att" onClick={() => void download()} data-att={key}>
      <IconFile /> {a.name} <small>{size(Number(a.size))}</small>
    </button>
  );
}

export interface Composer {
  draft: string;
  setDraft: (v: string | ((p: string) => string)) => void;
  note: boolean;
  setNote: (v: boolean) => void;
  files: File[];
  setFiles: (f: File[]) => void;
}

export default function ConversationPane({
  thread,
  composer,
  agentOptions,
  onSent,
  onDeleted,
}: {
  thread: Thread;
  composer: Composer;
  agentOptions: { value: string; label: string }[];
  onSent: () => void;
  onDeleted: () => void;
}): React.ReactElement {
  const { be, nameOf, othersOn, typing, settings, publishHere, refresh, addressesCustomers, customerTyping, customerHere } = useDesk();
  const toast = useToast();
  const c = thread.conversation;
  const { draft, setDraft, note, setNote, files, setFiles } = composer;
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [, tick] = useState(0);
  const msgs = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const nearBottom = useRef(true);

  // Who is typing: the desk's view (customers, agents' replies) and presence (agents' notes;
  // from cluster version 1.0.3 also the customer, whose widget publishes presence).
  useEffect(() => {
    const iv = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(iv);
  }, []);
  const typingNames = [...(typing.get(String(c.id)) ?? new Map<string, number>())]
    .filter(([, until]) => until > Date.now())
    .map(([n]) => n);
  const viewers = othersOn(c.id);
  for (const [a, v] of viewers) if (v.writing && !typingNames.includes(nameOf(a))) typingNames.push(nameOf(a));
  const customerName = c.requesterName || 'Visitor';
  const customerOnPresence = customerTyping(String(c.id), c.requester);
  if (customerOnPresence && !typingNames.includes(customerName)) typingNames.push(customerName);

  // Keep the newest message in view, unless the agent scrolled up to read.
  useLayoutEffect(() => {
    const box = msgs.current;
    if (box && nearBottom.current) box.scrollTop = box.scrollHeight;
  }, [thread]);
  useLayoutEffect(() => {
    nearBottom.current = true;
    const box = msgs.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [c.id]);

  const update = (args: Record<string, string>) =>
    be
      .call('update', { id: String(c.id), status: null, priority: null, assignee: null, ...args })
      .then(refresh)
      .catch((e: unknown) => toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) }));

  const remove = async () => {
    if (!window.confirm(`Delete conversation #${c.id} for everyone, with its messages, notes and files? This cannot be undone.`)) return;
    setDeleting(true);
    try {
      // A long conversation goes in steps, one call each.
      while (!(await be.call<{ done: boolean }>('deleteConversation', { id: String(c.id) })).done);
      toast.show({ variant: 'success', description: `Conversation #${c.id} deleted` });
      onDeleted();
    } catch (e) {
      toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setDeleting(false);
    }
  };

  const send = async (status: string | null) => {
    const body = draft.trim();
    if (!body && !files.length) return;
    setSending(true);
    try {
      // Agents' files are blobs of the app, uploaded first; the reply names them.
      const attachments = [];
      for (const f of files) {
        if (f.size > MAX_AGENT_FILE) throw new Error(`${f.name} is over 16 MB`);
        attachments.push({ blob: await be.upload(f), name: f.name });
      }
      await be.call('reply', { id: String(c.id), body, note, status: note ? null : status, attachments });
      setDraft('');
      setFiles([]);
      publishHere(c.id, null);
      nearBottom.current = true;
      onSent();
    } catch (e) {
      toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSending(false);
    }
  };

  const onInput = (v: string) => {
    setDraft(v);
    if (!v.trim()) return;
    // Other agents see it through presence, which costs nothing in the log; a reply is also
    // addressed to the customer (cluster version 1.0.3), whose widget then shows it.
    publishHere(c.id, note ? 'note' : 'reply', note ? undefined : c.requester);
    // Unless the cluster takes presence addressed to a customer and their widget is on it, they
    // see a reply being written only through the desk: a log entry, so at most one every 4 s,
    // and never for a note. (An rc.47 node ignores `to` without refusing it.)
    const viaPresence = addressesCustomers === true && customerHere(c.requester);
    if (!note && !viaPresence && Date.now() - lastTyping.current > 4000) {
      lastTyping.current = Date.now();
      be.call('typing', { id: String(c.id) }).catch(() => {});
    }
  };

  const macros = Object.keys(settings?.macros ?? {});
  const requester = c.requesterName || c.requesterEmail || 'Visitor';

  return (
    <Pane data-testid="conversation">
      <Head>
        <div className="title">
          <h2>
            {c.subject} <span className="id">#{c.id}</span>
          </h2>
          <div className="sub">
            {c.kind === 'chat' ? 'Live chat' : 'Ticket'} with <b>{requester}</b>
            {c.requesterEmail && c.requesterName ? <span className="muted"> · {c.requesterEmail}</span> : null}
          </div>
          {viewers.length > 0 && (
            <div className="here" data-testid="here">
              {viewers.map(([a, v]) => (
                <span key={a} className="viewer" title={a}>
                  <IconEye /> {nameOf(a)}
                  {v.writing === 'note' ? ' · writing a note' : v.writing === 'reply' ? ' · replying' : ''}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="ctl">
          <SelectMenu
            className="sel"
            testId="status-select"
            ariaLabel="Status"
            value={c.status}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'pending', label: 'Pending' },
              { value: 'solved', label: 'Solved' },
              { value: 'closed', label: 'Closed' },
            ]}
            onChange={(v) => void update({ status: v })}
          />
          <SelectMenu
            className="sel"
            testId="priority-select"
            ariaLabel="Priority"
            value={c.priority}
            options={[
              { value: 'low', label: 'Low' },
              { value: 'normal', label: 'Normal' },
              { value: 'high', label: 'High' },
              { value: 'urgent', label: 'Urgent' },
            ]}
            onChange={(v) => void update({ priority: v })}
          />
          <SelectMenu
            className="sel wide"
            testId="assignee-select"
            ariaLabel="Assignee"
            placeholder="Unassigned"
            value={c.assignee ?? ''}
            options={agentOptions}
            onChange={(v) => void update({ assignee: v })}
          />
          <Button $variant="quiet" type="button" onClick={() => void remove()} disabled={deleting} aria-label="Delete conversation" title="Delete conversation" data-testid="delete-conversation">
            <IconTrash />
          </Button>
        </div>
      </Head>

      <Msgs
        ref={msgs}
        onScroll={(e) => {
          const b = e.currentTarget;
          nearBottom.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
        }}
      >
        {thread.messages.map((m) =>
          m.kind === 'system' ? (
            <div key={m.seq} className="system">
              <span>{m.body}</span>
            </div>
          ) : (
            <div key={m.seq} className={`msg ${m.kind}`}>
              <AvatarGlyph seed={m.kind === 'customer' ? requester : nameOf(m.author)} size="md" />
              <div className="bubble-wrap">
                <div className="meta">
                  {m.kind === 'note' && (
                    <span className="note-tag">
                      <IconLock /> Internal note
                    </span>
                  )}
                  <b>{m.kind === 'customer' ? requester : nameOf(m.author)}</b>
                  <span>{when(m.at)}</span>
                </div>
                {m.body && <div className="bubble">{m.body}</div>}
                {m.attachments?.length > 0 && (
                  <div className="atts">
                    {m.attachments.map((a) => (
                      <AttachmentView key={a.n} convId={c.id} seq={m.seq} a={a} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          ),
        )}
        {c.rating !== '0' && (
          <div className="system rated">
            <span>
              Customer rated this {c.rating === '2' ? 'good' : 'bad'}
              {c.ratingComment ? `: “${c.ratingComment}”` : ''}
            </span>
          </div>
        )}
      </Msgs>

      {/* `data-customer-presence`: the customer's typing came through presence (cluster version 1.0.3). */}
      <TypingLine data-testid="typing" data-customer-presence={customerOnPresence ? '1' : undefined} aria-live="polite">
        {typingNames.length > 0 && (
          <>
            <span className="dots">
              <i />
              <i />
              <i />
            </span>
            {typingNames.join(', ')} {typingNames.length > 1 ? 'are' : 'is'} typing…
          </>
        )}
      </TypingLine>

      <Compose
        className={note ? 'note' : ''}
        onSubmit={(e) => {
          e.preventDefault();
          void send(null);
        }}
        data-testid="compose"
      >
        <div className="tabs">
          <button type="button" aria-pressed={!note} onClick={() => setNote(false)} data-tab="reply">
            Reply
          </button>
          <button type="button" aria-pressed={note} onClick={() => setNote(true)} data-tab="note">
            <IconLock /> Internal note
          </button>
          <span className="grow" />
          {macros.length > 0 && (
            <SelectMenu
              className="macro"
              testId="macro"
              ariaLabel="Insert a saved reply"
              placeholder="Saved replies"
              value=""
              options={macros}
              onChange={(m) => {
                const text = settings?.macros[m] ?? '';
                setDraft((p) => (p ? `${p}${p.endsWith('\n') ? '' : '\n'}${text}` : text));
                textarea.current?.focus();
              }}
            />
          )}
        </div>
        <textarea
          ref={textarea}
          id="reply"
          value={draft}
          placeholder={note ? 'Write a note only agents see…' : `Reply to ${requester}… (Ctrl+Enter sends)`}
          onChange={(e) => onInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send(null);
            }
          }}
        />
        {files.length > 0 && (
          <div className="files">
            {files.map((f, i) => (
              <span className="chip" key={`${f.name}-${i}`}>
                <IconPaperclip size={12} /> {f.name} <small>{size(f.size)}</small>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                  <IconX size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <label className="attach" title="Attach files (up to 16 MB each)">
            <input
              type="file"
              multiple
              hidden
              data-testid="attach"
              onChange={(e) => {
                setFiles([...files, ...Array.from(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <IconPaperclip /> Attach
          </label>
          <span className="hint">{note ? 'Only agents see notes.' : ''}</span>
          <span className="grow" />
          {note ? (
            <Button $variant="primary" type="submit" disabled={sending} data-testid="send">
              Add note
            </Button>
          ) : (
            <>
              <Button type="submit" disabled={sending} data-testid="send">
                Send
              </Button>
              <Button type="button" disabled={sending} onClick={() => void send('pending')} data-testid="send-pending">
                Send · pending
              </Button>
              <Button $variant="primary" type="button" disabled={sending} onClick={() => void send('solved')} data-testid="send-solved">
                Send · solved
              </Button>
            </>
          )}
        </div>
      </Compose>
    </Pane>
  );
}

const Pane = styled(Column)`
  background: ${t.color.panel};
`;
const Head = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid ${t.color.border};
  flex-wrap: wrap;
  .title { min-width: 0; flex: 1 1 260px; }
  h2 { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.3; }
  .id { color: ${t.color.text3}; font-weight: 500; font-size: 13px; }
  .sub { font-size: 12.5px; color: ${t.color.text2}; margin-top: 2px; }
  .muted { color: ${t.color.text3}; }
  .here { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .viewer {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    font-weight: 600;
    color: ${t.color.accentText};
    background: ${t.color.accentDim};
    border-radius: 999px;
    padding: 2px 9px;
  }
  .ctl { display: flex; gap: 6px; flex-wrap: wrap; }
  .sel > button {
    min-height: 32px;
    padding: 0 10px;
    font-size: 12.5px;
    background: ${t.color.raised};
    border: 1px solid ${t.color.borderStrong};
    border-radius: ${t.radiusControl};
    min-width: 96px;
  }
  .sel.wide > button { min-width: 140px; }
`;
const Msgs = styled.div`
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 18px 18px 8px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: ${t.color.raised2};
  .msg { display: flex; gap: 10px; max-width: 82%; }
  .msg.agent, .msg.note { align-self: flex-end; flex-direction: row-reverse; }
  .bubble-wrap { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .msg.agent .bubble-wrap, .msg.note .bubble-wrap { align-items: flex-end; }
  .meta { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: ${t.color.text3}; }
  .meta b { color: ${t.color.text2}; font-weight: 650; }
  .note-tag { display: inline-flex; align-items: center; gap: 3px; color: ${t.color.high}; font-weight: 650; }
  .bubble {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 13.5px;
    line-height: 1.5;
    padding: 9px 13px;
    border-radius: 14px;
    background: ${t.color.panel};
    border: 1px solid ${t.color.border};
  }
  .msg.customer .bubble { border-top-left-radius: 4px; }
  .msg.agent .bubble {
    background: ${t.color.accent};
    color: ${t.color.onAccent};
    border-color: transparent;
    border-top-right-radius: 4px;
  }
  .msg.note .bubble {
    background: color-mix(in srgb, ${t.color.high} 10%, ${t.color.panel});
    border: 1px dashed color-mix(in srgb, ${t.color.high} 45%, transparent);
    border-top-right-radius: 4px;
  }
  .system { align-self: center; text-align: center; }
  .system span {
    display: inline-block;
    font-size: 11.5px;
    color: ${t.color.text3};
    background: ${t.color.panel};
    border: 1px solid ${t.color.border};
    border-radius: 999px;
    padding: 3px 12px;
  }
  .system.rated span { color: ${t.color.done}; }
  .atts { display: flex; flex-wrap: wrap; gap: 6px; }
  .att {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font: inherit;
    font-size: 12.5px;
    color: ${t.color.text};
    background: ${t.color.panel};
    border: 1px solid ${t.color.border};
    border-radius: 10px;
    padding: 6px 10px;
    cursor: pointer;
    small { color: ${t.color.text3}; }
    &:hover { border-color: ${t.color.borderStrong}; }
  }
  .att.img { padding: 3px; }
  .att.img img { display: block; max-width: 220px; max-height: 160px; border-radius: 8px; }
  .att.img .ph { padding: 20px; font-size: 11px; color: ${t.color.text3}; }
`;
const blink = keyframes`0%,80%,100%{opacity:.25}40%{opacity:1}`;
const TypingLine = styled.div`
  min-height: 24px;
  padding: 4px 18px;
  font-size: 12px;
  color: ${t.color.text3};
  display: flex;
  align-items: center;
  gap: 6px;
  background: ${t.color.raised2};
  .dots { display: inline-flex; gap: 3px; }
  .dots i { width: 5px; height: 5px; border-radius: 50%; background: ${t.color.text3}; animation: ${blink} 1.2s infinite; }
  .dots i:nth-child(2) { animation-delay: 0.2s; }
  .dots i:nth-child(3) { animation-delay: 0.4s; }
`;
const Compose = styled.form`
  border-top: 1px solid ${t.color.border};
  padding: 10px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: ${t.color.panel};
  &.note { background: color-mix(in srgb, ${t.color.high} 6%, ${t.color.panel}); }
  .tabs { display: flex; align-items: center; gap: 4px; }
  .tabs > button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    color: ${t.color.text2};
    background: transparent;
    border: 1px solid transparent;
    border-radius: ${t.radiusControl};
    padding: 5px 12px;
    cursor: pointer;
    &:hover { color: ${t.color.text}; background: ${t.color.hover}; }
    &[aria-pressed='true'] { color: ${t.color.text}; background: ${t.color.raised2}; border-color: ${t.color.border}; }
  }
  &.note .tabs > button[data-tab='note'][aria-pressed='true'] { color: ${t.color.high}; }
  .grow { flex: 1 1 auto; }
  .macro > button {
    min-height: 30px;
    padding: 0 10px;
    font-size: 12.5px;
    background: ${t.color.raised};
    border: 1px solid ${t.color.border};
    border-radius: ${t.radiusControl};
  }
  textarea {
    width: 100%;
    min-height: 84px;
    max-height: 240px;
    resize: vertical;
    font: inherit;
    font-size: 13.5px;
    line-height: 1.5;
    color: ${t.color.text};
    background: ${t.color.raised};
    border: 1px solid ${t.color.borderStrong};
    border-radius: 10px;
    padding: 10px 12px;
    outline: none;
    &:focus { border-color: ${t.color.accentBorder}; box-shadow: 0 0 0 3px ${t.focus}; }
    &::placeholder { color: ${t.color.text3}; }
  }
  .files { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    background: ${t.color.raised2};
    border: 1px solid ${t.color.border};
    border-radius: 999px;
    padding: 2px 4px 2px 10px;
    small { color: ${t.color.text3}; }
    button { display: inline-grid; place-items: center; border: none; background: none; cursor: pointer; color: ${t.color.text3}; width: 20px; height: 20px; border-radius: 50%; }
    button:hover { background: ${t.color.hover}; color: ${t.color.text}; }
  }
  .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .attach {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 600;
    color: ${t.color.text2};
    cursor: pointer;
    padding: 6px 10px;
    border-radius: ${t.radiusControl};
    &:hover { background: ${t.color.hover}; color: ${t.color.text}; }
  }
  .hint { font-size: 12px; color: ${t.color.text3}; }
`;
