/**
 * Settings: your name, the widget and how it goes on a website (public links, embed code, file
 * uploads on an existing link, files for customers), business hours, first-response targets, identity verification and saved
 * replies. Admins change the desk's; every agent changes their own name.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import { useLocation } from 'react-router-dom';
import { useToast } from '@calimero-network/mero-design';

import { tokens as t } from '../../theme';
import { useDesk } from '../../desk/DeskProvider';
import { DAYS, OFFSETS, hhmm, minutesOf, offsetLabel, short } from '../../desk/format';
import { embedCode, onPackageHost, packageLoaderUrl, widgetLoaderUrl, widgetUnframeable } from '../../desk/embed';
import type { DeskSettings, Hours, Sla, WidgetConfig } from '../../desk/types';
import type { Egress } from '../../shared/backend';
import { size } from '../../shared/util';
import {
  LINK_UPLOADS_UNSUPPORTED,
  VISITOR_BODY_BYTES,
  canAllowUploads,
  linkTakesUploads,
  linkUploadsUnsupported,
  sizeLabel,
  type PublicLink,
} from '../../shared/live';
import {
  EMBEDDING_OFF,
  EMBED_SITES_UNSUPPORTED,
  embedSitesProblem,
  embedSitesUnsupported,
  framesFromPackage,
  sitesOf,
  type EmbedSites,
} from '../../shared/embedSites';
import { IconChat, IconCheck, IconX } from '../../components/icons';
import { Button, Input, Label, Page, Panel, Select, copyText } from '../../components/ui';
import { Intro } from './KnowledgePage';

const SECTIONS = [
  ['you', 'You'],
  ['widget', 'Widget'],
  ['embed', 'Website'],
  ['files', 'Files'],
  ['hours', 'Business hours'],
  ['sla', 'Targets'],
  ['identity', 'Identity'],
  ['replies', 'Saved replies'],
] as const;


export default function SettingsPage(): React.ReactElement {
  const { settings, reloadSettings, nameOf } = useDesk();
  const toast = useToast();
  const { hash } = useLocation();

  useEffect(() => {
    void reloadSettings();
  }, [reloadSettings]);
  useEffect(() => {
    if (!hash || !settings) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash, settings]);

  if (!settings) return <Page />;
  const act = async (p: Promise<unknown>) => {
    try {
      await p;
      toast.show({ variant: 'success', description: 'Saved' });
      await reloadSettings();
    } catch (e) {
      toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) });
    }
  };
  const dis = !settings.admin;

  return (
    <Page>
      <Intro>
        <div>
          <h1>Settings</h1>
          <p>
            {settings.admin
              ? 'How the desk looks to customers, when it is open, and how fast you answer.'
              : `Only the organization's admins change the widget, hours, targets and identity verification. You are ${nameOf(settings.me)}.`}
          </p>
        </div>
      </Intro>
      <Layout>
        <nav className="toc" aria-label="Settings sections">
          {SECTIONS.map(([id, label]) => (
            <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
              {label}
            </a>
          ))}
        </nav>
        <div className="col">
          <YouSection settings={settings} act={act} />
          <WidgetSection widget={settings.widget} disabled={dis} act={act} />
          <EmbedSection disabled={dis} />
          <FilesSection storage={settings.storage} />
          <HoursSection hours={settings.hours} disabled={dis} act={act} />
          <SlaSection sla={settings.sla} disabled={dis} act={act} />
          <IdentitySection on={settings.identityVerification} disabled={dis} act={act} />
          <RepliesSection macros={settings.macros} act={act} />
          <Panel>
            <h3>Agents taking chats</h3>
            <p className="help">New chats go round robin to these agents. Each agent switches it with Available in the top bar.</p>
            {settings.available.length ? (
              <div className="chips">
                {settings.available.map((a) => (
                  <span key={a} className="chip" title={a}>
                    <span className="dot" /> {nameOf(a)}
                  </span>
                ))}
              </div>
            ) : (
              <p className="muted">Nobody: new chats wait unassigned, and the widget shows the away message.</p>
            )}
          </Panel>
        </div>
      </Layout>
    </Page>
  );

}

type Act = (p: Promise<unknown>) => Promise<void>;

function YouSection({ settings: s, act: run }: { settings: DeskSettings; act: Act }) {
  const { be } = useDesk();
  const [name, setName] = useState(s.names[s.me] || '');
  return (
    <Panel as="form" id="you" onSubmit={(e: React.SyntheticEvent) => { e.preventDefault(); void run(be.call('setMyName', { name })); }}>
      <h3>You</h3>
      <p className="help">
        Customers see this name on your replies and when you're typing. Without one they see{' '}
        {s.me.length > 20 ? '“Support”' : `“${s.me.split(/[@. ]/)[0]}”`}.
      </p>
      <div className="inline">
        <Input name="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="what customers see, e.g. Sam" />
        <Button type="submit">Save</Button>
      </div>
    </Panel>
  );
}

function WidgetSection({ widget, disabled, act }: { widget: WidgetConfig; disabled: boolean; act: Act }) {
  const { be } = useDesk();
  const [w, setW] = useState(widget);
  useEffect(() => setW(widget), [widget]);
  return (
    <Panel as="form" id="widget" onSubmit={(e: React.SyntheticEvent) => { e.preventDefault(); void act(be.call('setWidget', { config: w })); }}>
      <h3>Widget</h3>
      <div className="widget">
        <div className="fields">
          <Label>
            Title
            <Input name="title" value={w.title} disabled={disabled} onChange={(e) => setW({ ...w, title: e.target.value })} />
          </Label>
          <Label>
            Greeting
            <Input name="greeting" value={w.greeting} disabled={disabled} onChange={(e) => setW({ ...w, greeting: e.target.value })} />
          </Label>
          <Label>
            Away message
            <Input name="offlineMessage" value={w.offlineMessage} disabled={disabled} onChange={(e) => setW({ ...w, offlineMessage: e.target.value })} />
          </Label>
          <div className="inline">
            <Label className="color">
              Color
              <input type="color" name="color" value={w.color} disabled={disabled} onChange={(e) => setW({ ...w, color: e.target.value })} />
            </Label>
            <label className="check">
              <input type="checkbox" name="requireEmail" checked={w.requireEmail} disabled={disabled} onChange={(e) => setW({ ...w, requireEmail: e.target.checked })} />
              Ask for an email <span>before a chat starts</span>
            </label>
          </div>
        </div>
        <div className="preview" aria-label="Widget preview">
          <div className="win">
            <div className="wh" style={{ background: w.color }}>
              <b>{w.title || 'Support'}</b>
              <span>{w.greeting || 'Hi! How can we help?'}</span>
            </div>
            <div className="wb">
              <div className="bubble">Hi, I can’t find my invoice.</div>
              <div className="bubble agent" style={{ background: w.color }}>
                It’s under Billing → Invoices. Want me to send it?
              </div>
            </div>
          </div>
          <span className="launcher" style={{ background: w.color }}>
            <IconChat size={18} />
          </span>
        </div>
      </div>
      <div className="end">
        <Button $variant="primary" type="submit" disabled={disabled}>
          Save widget
        </Button>
      </div>
    </Panel>
  );
}

function EmbedSection({ disabled }: { disabled: boolean }) {
  const { be } = useDesk();
  const toast = useToast();
  // The token is shown once: kept, so the code follows the list of websites below.
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The desk's websites (`GET /apps/{app}/embed-sites`), for its managers; `null` until read.
  const [sites, setSites] = useState<EmbedSites | null>(null);
  const [sitesError, setSitesError] = useState<{ unsupported: boolean; text: string } | null>(null);
  useEffect(() => {
    if (disabled) return;
    be.embedSites().then(
      (s) => { setSites(s); setSitesError(null); },
      (e: unknown) =>
        setSitesError({ unsupported: embedSitesUnsupported(e), text: embedSitesUnsupported(e) ? EMBED_SITES_UNSUPPORTED : e instanceof Error ? e.message : String(e) }),
    );
  }, [be, disabled]);
  const fromPackage = framesFromPackage(onPackageHost(), sites);
  const code = token ? embedCode(fromPackage ? packageLoaderUrl(be.desk) : widgetLoaderUrl(), be.desk, token) : null;
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setToken(await be.createPublicLink());
      setLinksVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const [linksVersion, setLinksVersion] = useState(0);
  return (
    <Panel id="embed">
      <h3>Put the widget on your website</h3>
      <p className="help">
        Visitors reach this desk through a public link: anyone holding it may call the desk's customer methods, nothing
        else, and each visitor only ever sees their own conversations.
      </p>
      {!disabled && (
        <p className="muted mode" data-testid="embed-mode" data-mode={fromPackage ? 'package' : 'host'}>
          {fromPackage
            ? "Websites load the widget from this desk's signed package; the node lets only the websites listed below show it."
            : 'Websites load the widget from its own host, as before. List your websites below to serve it from the desk’s signed package instead.'}
        </p>
      )}
      {!fromPackage && widgetUnframeable() && (
        <p className="err" data-testid="embed-unframeable">
          This console is served by the node, whose pages no other website may frame until you list your websites below,
          so a widget loaded from here will not open on your site yet. Until then, use the embed code from a console on your
          support host.
        </p>
      )}
      <div className="inline">
        <Button type="button" $variant={code ? 'ghost' : 'primary'} onClick={() => void make()} disabled={disabled || busy} id="mk">
          {busy ? 'Creating…' : code ? 'Create another link' : 'Create a public link and embed code'}
        </Button>
      </div>
      {code && (
        <div className="embed" data-testid="embed">
          <p className="help">
            Paste before <code>&lt;/body&gt;</code> on every page (the token is shown once):
          </p>
          <pre className="code">{code}</pre>
          <Button
            $small
            type="button"
            onClick={() => void copyText(code).then((ok) => toast.show({ variant: ok ? 'success' : 'error', description: ok ? 'Copied' : 'Copy refused by the browser' }))}
          >
            Copy
          </Button>
        </div>
      )}
      {error && <p className="err">{error}</p>}
      {!disabled && <SitesField sites={sites} error={sitesError} onSaved={setSites} />}
      {!disabled && <LinksList version={linksVersion} />}
    </Panel>
  );
}

/**
 * "Websites that show the widget": the desk's list (`PUT /apps/{app}/embed-sites`, with the
 * manager's passkey), the owner's half of framing the widget from the desk's signed package
 * (https://calimero-network.github.io/core/build/guides/frontends/#pages-other-websites-may-frame).
 * Checked here as the node checks it (shared/embedSites.ts), and the node's answer counts:
 * `409 FEATURE_NOT_ACTIVE` below cluster version 1.0.13 says the cluster needs to be newer.
 */
function SitesField({
  sites,
  error,
  onSaved,
}: {
  sites: EmbedSites | null;
  error: { unsupported: boolean; text: string } | null;
  onSaved: (s: EmbedSites) => void;
}) {
  const { be } = useDesk();
  const toast = useToast();
  // Filled while rendering, not in an effect: an effect runs after the field is on screen and would
  // wipe what was typed in between.
  const listed = sites ? sites.sites.join('\n') : '';
  const [filled, setFilled] = useState(sites);
  const [text, setText] = useState(listed);
  if (sites !== filled) {
    setFilled(sites);
    setText(listed);
  }
  const [note, setNote] = useState<{ unsupported: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setNote(null);
    const list = sitesOf(text);
    // The devserver's demo website is on loopback, over plain HTTP; a node takes https only.
    const problem = embedSitesProblem(list, { loopback: be.mode === 'devserver' });
    if (problem) return setNote({ unsupported: false, text: problem.message });
    setBusy(true);
    try {
      onSaved(await be.setEmbedSites(list));
      toast.show({ variant: 'success', description: list.length ? 'Saved: these websites show the widget' : 'Saved: no website shows the widget from the package' });
    } catch (err) {
      const unsupported = embedSitesUnsupported(err);
      setNote({ unsupported, text: unsupported ? EMBED_SITES_UNSUPPORTED : err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  if (error) return <p className={error.unsupported ? 'muted links-note' : 'err'} data-testid="sites-note">{error.text}</p>;
  if (!sites) return null;
  return (
    <form className="sites" data-testid="embed-sites" onSubmit={(e) => void save(e)}>
      <h4>Websites that show the widget</h4>
      <p className="help">
        One per line: <code>https://shop.example.com</code>, or <code>https://*.example.com</code> for every subdomain
        (at most 16). Only these websites may show the widget from the desk's signed package, and it talks only to them.
        Saving asks for your passkey; an empty list turns it off.
      </p>
      {!sites.allowEmbedding && <p className="err" data-testid="embedding-off">{EMBEDDING_OFF}</p>}
      <textarea
        name="sites"
        aria-label="Websites that show the widget"
        rows={Math.max(2, Math.min(6, text.split('\n').length + 1))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="https://shop.example.com"
        spellCheck={false}
      />
      <div className="inline">
        <Button type="submit" $small disabled={busy} data-testid="save-sites">
          {busy ? 'Saving…' : 'Save websites'}
        </Button>
      </div>
      {note && <p className={note.unsupported ? 'muted note' : 'err note'} data-testid="sites-note">{note.text}</p>}
    </form>
  );
}

/**
 * The desk's public links, and whether each takes the widget's files as one byte body. A link
 * made before cluster version 1.0.3, or without `maxBodyBytes`, takes them in pieces; "Allow file uploads"
 * gives it the 10 MiB the widget sends (`POST /apps/{app}/public-links/{link}`,
 * https://calimero-network.github.io/core/protocol/blobs/#bodies-from-visitors), so the website
 * keeps its embed code. Only the instance's managers see the list.
 */
function LinksList({ version }: { version: number }) {
  const { be } = useDesk();
  const toast = useToast();
  const [links, setLinks] = useState<PublicLink[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Per link: the cluster cannot do it yet, or the request failed.
  const [notes, setNotes] = useState<Record<string, { unsupported: boolean; text: string }>>({});
  const load = useCallback(
    () =>
      be.publicLinks().then(
        (l) => { setLinks(l); setListError(null); },
        (e: unknown) => setListError(e instanceof Error ? e.message : String(e)),
      ),
    [be],
  );
  useEffect(() => {
    void load();
  }, [load, version]);
  const allow = async (link: string) => {
    setBusy(link);
    setNotes((n) => {
      const next = { ...n };
      delete next[link];
      return next;
    });
    try {
      await be.allowLinkUploads(link);
      toast.show({ variant: 'success', description: `This link now takes files up to ${sizeLabel(VISITOR_BODY_BYTES)}` });
      await load();
    } catch (e) {
      const unsupported = linkUploadsUnsupported(e);
      setNotes((n) => ({ ...n, [link]: { unsupported, text: unsupported ? LINK_UPLOADS_UNSUPPORTED : e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusy(null);
    }
  };
  if (listError) return <p className="muted links-note">Your public links could not be listed here ({listError}).</p>;
  if (!links?.length) return null;
  return (
    <div className="links" data-testid="public-links">
      <h4>Public links</h4>
      {links.map((l) => {
        const takes = linkTakesUploads(l);
        const note = notes[l.link];
        return (
          <div className="link" key={l.link} data-testid="public-link" data-link={l.link}>
            <div className="who">
              <b>{l.label || 'Unnamed link'}</b>
              <span className="key" title={l.link}>{short(l.link)}</span>
              {l.createdAt ? <span className="muted">made {new Date(l.createdAt * 1000).toLocaleDateString()}</span> : null}
              {l.expired && <span className="badge">Expired</span>}
            </div>
            {takes !== undefined && (
              <span className={`badge${takes ? ' on' : ''}`} data-testid="link-uploads" data-uploads={takes ? 'yes' : 'no'}>
                {takes
                  ? `Takes files up to ${sizeLabel(l.maxBodyBytes ?? 0)}`
                  : l.maxBodyBytes
                    ? `Files up to ${sizeLabel(l.maxBodyBytes)}, larger ones in pieces`
                    : 'Files in pieces'}
              </span>
            )}
            {canAllowUploads(l) && (
              <Button $small type="button" disabled={busy !== null} onClick={() => void allow(l.link)} data-testid="allow-uploads">
                {busy === l.link ? 'Allowing…' : `Allow file uploads (up to ${sizeLabel(VISITOR_BODY_BYTES)})`}
              </Button>
            )}
            {note && <p className={note.unsupported ? 'muted note' : 'err note'} data-testid="link-note">{note.text}</p>}
          </div>
        );
      })}
    </div>
  );
}

function FilesSection({ storage }: { storage?: DeskSettings['storage'] }) {
  const { be } = useDesk();
  const toast = useToast();
  const [eg, setEg] = useState<Egress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useMemo(() => () => be.egress().then(setEg).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))), [be]);
  useEffect(() => {
    void load();
  }, [load]);
  const status = error
    ? `Unknown (${error})`
    : !eg
      ? '…'
      : eg.on
        ? 'On: customers download files'
        : eg.declared === false
          ? 'Not declared by this release'
          : 'Off: customers cannot download files';
  return (
    <Panel id="files">
      <h3>Files for customers</h3>
      <p className="help">
        Customers download the files agents attach only while <b>bytes egress</b> is on: the release declares it, and the
        desk's owner or an admin switches it on with a passkey. It is off on every new desk. Agents always get files.
      </p>
      {storage && (
        <p className="help" data-testid="storage">
          Files from customers take {size(Number(storage.bytes))} of {size(Number(storage.maxBytes))} ({storage.files} of{' '}
          {storage.maxFiles} files). Delete conversations you no longer need to make room.
        </p>
      )}
      <div className="inline status">
        <span className={`state${eg?.on ? ' on' : ''}`} data-testid="egress-status">
          {eg?.on ? <IconCheck /> : <IconX />} {status}
        </span>
        <span className="grow" />
        {be.setEgress && eg?.canChange && eg.declared !== false && (
          <Button
            type="button"
            id="egb"
            onClick={() =>
              void be.setEgress!(!eg.on)
                .then(() => {
                  toast.show({ variant: 'success', description: 'Saved' });
                  return load();
                })
                .catch((e: unknown) => toast.show({ variant: 'error', description: e instanceof Error ? e.message : String(e) }))
            }
          >
            {eg.on ? 'Turn off' : 'Turn on'}
          </Button>
        )}
      </div>
    </Panel>
  );
}

function HoursSection({ hours, disabled, act }: { hours: Hours; disabled: boolean; act: Act }) {
  const { be } = useDesk();
  const [enabled, setEnabled] = useState(hours.enabled);
  const [offset, setOffset] = useState(hours.utcOffsetMinutes);
  const [days, setDays] = useState(() =>
    DAYS.map((_, i) => {
      const x = hours.windows.find((w) => w.day === i);
      return { on: Boolean(x), open: hhmm(x?.open ?? 540), close: x?.close === 1440 ? '23:59' : hhmm(x?.close ?? 1020) };
    }),
  );
  const browser = -new Date().getTimezoneOffset();
  const save = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const windows = days
      .map((d, i) => ({ ...d, day: i }))
      .filter((d) => d.on)
      .map((d) => ({ day: d.day, open: minutesOf(d.open), close: d.close === '23:59' ? 1440 : minutesOf(d.close) }));
    void act(be.call('setHours', { hours: { enabled, utcOffsetMinutes: offset, windows } }));
  };
  return (
    <Panel as="form" id="hours" onSubmit={save}>
      <h3>Business hours</h3>
      <p className="help">
        Outside these hours the widget shows the away message and when you're back, even if an agent is marked available.
        Customers can still write.
      </p>
      <div className="inline">
        <label className="check">
          <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => setEnabled(e.target.checked)} name="enabled" />
          Use business hours
        </label>
        <span className="grow" />
        <Select value={offset} disabled={disabled} onChange={(e) => setOffset(Number(e.target.value))} aria-label="Time zone" style={{ width: 140 }}>
          {OFFSETS.map((m) => (
            <option key={m} value={m}>
              {offsetLabel(m)}
            </option>
          ))}
        </Select>
        <span className="muted">your browser: {offsetLabel(browser)}</span>
      </div>
      <div className="days">
        {DAYS.map((d, i) => {
          const x = days[i]!;
          const set = (patch: Partial<typeof x>) => setDays(days.map((y, j) => (j === i ? { ...y, ...patch } : y)));
          return (
            <div className={`day${x.on ? '' : ' off'}`} key={d}>
              <label className="check">
                <input type="checkbox" checked={x.on} disabled={disabled} onChange={(e) => set({ on: e.target.checked })} />
                {d}
              </label>
              <input type="time" value={x.open} disabled={disabled || !x.on} onChange={(e) => set({ open: e.target.value })} aria-label={`${d} opens`} />
              <span className="muted">–</span>
              <input type="time" value={x.close} disabled={disabled || !x.on} onChange={(e) => set({ close: e.target.value })} aria-label={`${d} closes`} />
            </div>
          );
        })}
      </div>
      <div className="end">
        <Button $variant="primary" type="submit" disabled={disabled}>
          Save hours
        </Button>
      </div>
    </Panel>
  );
}

function SlaSection({ sla, disabled, act }: { sla: Sla; disabled: boolean; act: Act }) {
  const { be } = useDesk();
  const [v, setV] = useState(sla);
  useEffect(() => setV(sla), [sla]);
  return (
    <Panel as="form" id="sla" onSubmit={(e: React.SyntheticEvent) => { e.preventDefault(); void act(be.call('setSla', { sla: v })); }}>
      <h3>First-response targets</h3>
      <p className="help">Minutes to the first reply, per priority. The inbox shows when a reply is due and flags breaches; reports count them.</p>
      <div className="sla">
        {(['urgent', 'high', 'normal', 'low'] as const).map((p) => (
          <Label key={p}>
            {p[0]!.toUpperCase() + p.slice(1)}
            <Input type="number" min={1} name={p} value={v[p]} disabled={disabled} onChange={(e) => setV({ ...v, [p]: Number(e.target.value) })} />
          </Label>
        ))}
      </div>
      <div className="end">
        <Button $variant="primary" type="submit" disabled={disabled}>
          Save targets
        </Button>
      </div>
    </Panel>
  );
}

const IDENTITY_SERVER = `import { createHmac } from "node:crypto";

const expires = Math.floor(Date.now() / 1000) + 600; // ten minutes, at most a day
const text = [userId, name, email, expires].join("\\n");
const hash = createHmac("sha256", SECRET).update(text).digest("hex");`;
const IDENTITY_PAGE = `MeroSupport.identify({ userId, name, email, expires, hash });
// and when they sign out:
MeroSupport.logout();`;

function IdentitySection({ on, disabled, act }: { on: boolean; disabled: boolean; act: Act }) {
  const { be } = useDesk();
  const [secret, setSecret] = useState('');
  return (
    <Panel as="form" id="identity" onSubmit={(e: React.SyntheticEvent) => { e.preventDefault(); void act(be.call('setIdentitySecret', { secret })).then(() => setSecret('')); }}>
      <h3>
        Identity verification <span className={`badge${on ? ' on' : ''}`}>{on ? 'On' : 'Off'}</span>
      </h3>
      <p className="help">
        Your server signs a signed-in user's id, name and email and a time the signature expires with this secret, and the
        page passes them to <code>MeroSupport.identify</code>. Agents then see the customer as verified, with the name and
        email you signed. Until then they see what the visitor typed, as not verified. Call{' '}
        <code>MeroSupport.logout()</code> when the user signs out, so the next person in that browser starts afresh. The
        secret is write-only: nobody reads it back, and only attested nodes hold it.
      </p>
      <div className="embed">
        <p className="help">On your server, when a signed-in user loads the page:</p>
        <pre className="code" data-testid="identity-server">{IDENTITY_SERVER}</pre>
        <p className="help">On the page:</p>
        <pre className="code">{IDENTITY_PAGE}</pre>
      </div>
      <div className="inline">
        <Input name="secret" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="New secret: at least 16 characters; empty turns it off" disabled={disabled} />
        <Button type="submit" disabled={disabled}>
          Set
        </Button>
      </div>
    </Panel>
  );
}

function RepliesSection({ macros, act }: { macros: Record<string, string>; act: Act }) {
  const { be } = useDesk();
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  return (
    <Panel id="replies">
      <h3>Saved replies</h3>
      <p className="help">Insert them from the reply box with “Saved replies”.</p>
      <div className="macros">
        {Object.entries(macros).map(([k, v]) => (
          <div className="macro" key={k}>
            <b>{k}</b>
            <span>{v}</span>
            <Button $small $variant="danger" type="button" onClick={() => void act(be.call('setMacro', { name: k, text: '' }))}>
              Delete
            </Button>
          </div>
        ))}
        {Object.keys(macros).length === 0 && <p className="muted">None yet.</p>}
      </div>
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault();
          void act(be.call('setMacro', { name, text })).then(() => {
            setName('');
            setText('');
          });
        }}
      >
        <Input name="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" style={{ maxWidth: 180 }} />
        <Input name="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Text" />
        <Button type="submit">Add</Button>
      </form>
    </Panel>
  );
}

const Layout = styled.div`
  display: grid;
  grid-template-columns: 160px minmax(0, 860px);
  gap: 24px;
  align-items: start;
  @media (max-width: 940px) {
    grid-template-columns: minmax(0, 1fr);
    .toc { display: none; }
  }
  .toc {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    a {
      font-size: 13px;
      font-weight: 550;
      color: ${t.color.text2};
      padding: 7px 10px;
      border-radius: 8px;
      &:hover { background: ${t.color.hover}; color: ${t.color.text}; }
    }
  }
  .col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .col > * { scroll-margin-top: 12px; }
  .help code, .embed code { font-family: ${t.font.mono}; font-size: 11.5px; }
  .muted { color: ${t.color.text3}; font-size: 12.5px; }
  .err { color: ${t.color.urgent}; font-size: 12.5px; margin-top: 10px; }
  .inline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .inline > input { flex: 1 1 220px; }
  .grow { flex: 1 1 auto; }
  .end { display: flex; justify-content: flex-end; margin-top: 14px; }
  .check { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: ${t.color.text}; }
  .check span { font-weight: 400; color: ${t.color.text3}; font-size: 12.5px; }
  .widget { display: grid; grid-template-columns: minmax(0, 1fr) 240px; gap: 20px; }
  @media (max-width: 1100px) { .widget { grid-template-columns: minmax(0, 1fr); } }
  .fields { display: flex; flex-direction: column; gap: 12px; }
  .color { flex-direction: row; align-items: center; gap: 10px; }
  .color input { width: 40px; height: 30px; border: 1px solid ${t.color.borderStrong}; border-radius: 8px; padding: 2px; background: ${t.color.raised}; }
  .preview { position: relative; padding-bottom: 52px; }
  .win {
    border-radius: 14px;
    overflow: hidden;
    border: 1px solid ${t.color.border};
    box-shadow: ${t.shadowFloat};
    background: ${t.color.panel};
  }
  .wh { color: #fff; padding: 14px 14px 16px; display: flex; flex-direction: column; gap: 2px; }
  .wh b { font-size: 14px; }
  .wh span { font-size: 12px; opacity: 0.9; }
  .wb { padding: 12px; display: flex; flex-direction: column; gap: 8px; background: ${t.color.raised2}; }
  .bubble { font-size: 11.5px; padding: 7px 10px; border-radius: 12px; background: ${t.color.panel}; border: 1px solid ${t.color.border}; max-width: 85%; }
  .bubble.agent { align-self: flex-end; color: #fff; border-color: transparent; }
  .launcher {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 42px;
    height: 42px;
    border-radius: 50%;
    color: #fff;
    display: grid;
    place-items: center;
    box-shadow: ${t.shadowFloat};
  }
  .code {
    font-family: ${t.font.mono};
    font-size: 12px;
    background: ${t.color.raised2};
    border: 1px solid ${t.color.border};
    border-radius: 10px;
    padding: 12px 14px;
    white-space: pre-wrap;
    word-break: break-all;
    margin: 6px 0 10px;
  }
  .embed { margin-top: 14px; }
  .mode { margin: 0 0 10px; }
  .sites { margin-top: 18px; display: flex; flex-direction: column; gap: 6px; }
  .sites h4 { font-size: 12.5px; font-weight: 650; color: ${t.color.text2}; margin: 0; }
  .sites .help { margin: 0; }
  .sites .note { margin: 0; }
  .sites textarea {
    font-family: ${t.font.mono};
    font-size: 12px;
    color: ${t.color.text};
    background: ${t.color.raised};
    border: 1px solid ${t.color.borderStrong};
    border-radius: 8px;
    padding: 8px 10px;
    resize: vertical;
  }
  .links { margin-top: 18px; display: flex; flex-direction: column; gap: 6px; }
  .links h4 { font-size: 12.5px; font-weight: 650; color: ${t.color.text2}; margin: 0 0 2px; }
  .links-note { margin-top: 14px; }
  .link {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 8px 10px;
    border: 1px solid ${t.color.border};
    border-radius: 10px;
    background: ${t.color.raised};
    font-size: 13px;
  }
  .link .who { display: flex; align-items: baseline; gap: 8px; flex: 1 1 220px; min-width: 0; }
  .link .key { font-family: ${t.font.mono}; font-size: 11.5px; color: ${t.color.text3}; }
  .link .note { flex-basis: 100%; margin: 0; }
  .status .state { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: ${t.color.text2}; }
  .status .state.on { color: ${t.color.done}; }
  .days { display: flex; flex-direction: column; gap: 6px; margin-top: 14px; }
  .day { display: grid; grid-template-columns: 150px 120px 16px 120px; align-items: center; gap: 8px; }
  .day.off input[type='time'] { opacity: 0.45; }
  .day input[type='time'] {
    font: inherit;
    font-size: 13px;
    color: ${t.color.text};
    background: ${t.color.raised};
    border: 1px solid ${t.color.borderStrong};
    border-radius: 8px;
    padding: 6px 8px;
  }
  .sla { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
  @media (max-width: 720px) { .sla { grid-template-columns: repeat(2, minmax(0, 1fr)); } .day { grid-template-columns: 120px 1fr 12px 1fr; } }
  .badge { font-size: 11px; font-weight: 650; padding: 1px 8px; border-radius: 999px; background: ${t.color.raised2}; color: ${t.color.text3}; }
  .badge.on { background: ${t.color.goodBg}; color: ${t.color.done}; }
  .macros { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
  .macro {
    display: grid;
    grid-template-columns: 160px minmax(0, 1fr) auto;
    gap: 12px;
    align-items: center;
    padding: 8px 10px;
    border: 1px solid ${t.color.border};
    border-radius: 10px;
    background: ${t.color.raised};
    font-size: 13px;
    span { color: ${t.color.text2}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; padding: 4px 10px; border-radius: 999px; background: ${t.color.raised2}; border: 1px solid ${t.color.border}; }
  .chip .dot { width: 7px; height: 7px; border-radius: 50%; background: ${t.color.done}; }
`;
