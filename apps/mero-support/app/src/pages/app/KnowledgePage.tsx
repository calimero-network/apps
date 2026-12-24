/** The knowledge base: articles by category, and the editor. `/app/kb`, `/app/kb/new`, `/app/kb/:id`. */
import React, { useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useToast } from '@calimero-network/mero-design';

import { tokens as t } from '../../theme';
import { APP_ROUTE } from '../../config';
import { useDesk, useDeskView } from '../../desk/DeskProvider';
import type { Article } from '../../desk/types';
import { IconBook, IconPlus, IconThumbDown, IconThumbUp } from '../../components/icons';
import { Button, Input, Label, Page, Panel, TextArea } from '../../components/ui';
import { Pill } from './pills';

const BLANK = { id: null as string | null, title: '', body: '', category: '', published: true };

export default function KnowledgePage(): React.ReactElement {
  const { id } = useParams();
  const { be, refresh } = useDesk();
  const toast = useToast();
  const navigate = useNavigate();
  const list = useDeskView<Article[]>('articles', {});
  const articles = useMemo(() => list.data ?? [], [list.data]);
  const cats = useMemo(() => [...new Set(articles.map((a) => a.category || 'General'))], [articles]);
  const current = id === 'new' ? BLANK : articles.find((a) => String(a.id) === String(id)) ?? null;
  const [form, setForm] = useState(BLANK);
  const [saving, setSaving] = useState(false);
  // A new article, or another one: the form starts from it. A live redraw keeps the edits.
  const formKey = id === 'new' ? 'new' : current?.id ?? null;
  useEffect(() => {
    if (current) setForm({ id: current.id ?? null, title: current.title, body: current.body, category: current.category, published: current.published });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formKey]);

  const save = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const nid = await be.call<string>('saveArticle', {
        id: form.id ? String(form.id) : null,
        title: form.title,
        body: form.body,
        category: form.category,
        published: form.published,
      });
      toast.show({ variant: 'success', description: 'Saved' });
      refresh();
      navigate(`${APP_ROUTE}/kb/${nid}`);
    } catch (err) {
      toast.show({ variant: 'error', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!form.id || !window.confirm('Delete this article?')) return;
    try {
      await be.call('deleteArticle', { id: String(form.id) });
      refresh();
      navigate(`${APP_ROUTE}/kb`);
    } catch (err) {
      toast.show({ variant: 'error', description: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <Page>
      <Intro>
        <div>
          <h1>Knowledge base</h1>
          <p>
            Published articles appear in the widget’s help center, are suggested to customers while they write, and to you
            next to every conversation. Drafts are for agents only.
          </p>
        </div>
        <Button as={Link} to={`${APP_ROUTE}/kb/new`} $variant="primary" data-testid="kb-new">
          <IconPlus /> New article
        </Button>
      </Intro>
      <KbGrid>
        <Panel className="list">
          {articles.length === 0 && !list.loading ? (
            <div className="empty">
              <span className="ico">
                <IconBook size={20} />
              </span>
              <strong>No articles yet</strong>
              Answer the questions customers ask most, once.
            </div>
          ) : (
            cats.map((cat) => (
              <div key={cat} className="cat">
                <h4>{cat}</h4>
                {articles
                  .filter((a) => (a.category || 'General') === cat)
                  .map((a) => (
                    <Link key={a.id} to={`${APP_ROUTE}/kb/${a.id}`} className={`ka${String(a.id) === String(id) ? ' on' : ''}`} data-testid="kb-article">
                      <span className="kt">
                        {a.title}
                        {!a.published && <Pill>draft</Pill>}
                      </span>
                      <span className="votes">
                        <IconThumbUp size={11} /> {a.helpful} <IconThumbDown size={11} /> {a.unhelpful}
                      </span>
                    </Link>
                  ))}
              </div>
            ))
          )}
        </Panel>
        {current ? (
          <Panel as="form" onSubmit={save} className="editor" data-testid="kb-editor">
            <h3>{form.id ? 'Edit article' : 'New article'}</h3>
            <Label>
              Title
              <Input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} name="title" placeholder="How do I restore a backup?" />
            </Label>
            <Label>
              Category
              <Input value={form.category} list="kb-cats" onChange={(e) => setForm({ ...form, category: e.target.value })} name="category" placeholder="General" />
              <datalist id="kb-cats">
                {cats.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </datalist>
            </Label>
            <Label>
              Body
              <TextArea required rows={14} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} name="body" />
            </Label>
            <label className="check">
              <input type="checkbox" checked={form.published} onChange={(e) => setForm({ ...form, published: e.target.checked })} name="published" />
              Published <span>visible to customers in the help center</span>
            </label>
            <div className="row">
              {form.id && (
                <Button type="button" $variant="danger" onClick={() => void remove()}>
                  Delete
                </Button>
              )}
              <span className="grow" />
              <Button $variant="primary" type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save article'}
              </Button>
            </div>
          </Panel>
        ) : (
          <Panel className="pick">
            <p>{id ? 'This article is gone.' : 'Pick an article, or write a new one.'}</p>
          </Panel>
        )}
      </KbGrid>
    </Page>
  );
}

export const Intro = styled.div`
  display: flex;
  align-items: flex-end;
  gap: 16px;
  flex-wrap: wrap;
  h1 { font-size: 22px; font-weight: 700; letter-spacing: -0.03em; margin-bottom: 4px; }
  p { font-size: 13px; color: ${t.color.text2}; line-height: 1.55; max-width: 640px; }
  > div { flex: 1 1 320px; }
`;
const KbGrid = styled.div`
  display: grid;
  grid-template-columns: minmax(240px, 320px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  @media (max-width: 940px) { grid-template-columns: minmax(0, 1fr); }
  .list { padding: 10px; }
  .cat + .cat { margin-top: 8px; }
  h4 { font-size: 11px; font-weight: 650; color: ${t.color.text3}; padding: 8px 10px 4px; }
  .ka {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 10px;
    border-radius: 8px;
    &:hover { background: ${t.color.hover}; }
    &.on { background: ${t.color.panel}; box-shadow: ${t.shadowCard}; }
  }
  .kt { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
  .votes { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: ${t.color.text3}; }
  .empty { padding: 32px 16px; text-align: center; color: ${t.color.text3}; font-size: 13px; line-height: 1.6; }
  .empty strong { display: block; color: ${t.color.text}; font-size: 14px; }
  .empty .ico {
    display: inline-grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    margin-bottom: 10px;
    color: ${t.color.accentText};
    background: ${t.color.accentDim};
  }
  .editor { display: flex; flex-direction: column; gap: 14px; }
  .editor > h3 { margin: 0; }
  .check { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; }
  .check span { font-weight: 400; color: ${t.color.text3}; font-size: 12.5px; }
  .row { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1 1 auto; }
  .pick p { color: ${t.color.text3}; font-size: 13px; padding: 24px 0; text-align: center; }
`;
