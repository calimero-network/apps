/**
 * One desk, live: the backend (shared/backend.js, devserver or cluster), the desk's settings,
 * agents' names, the inbox counts, the node's event stream and the agents' presence. Every
 * screen of the console reads these from here.
 *
 * Live events bump `version`, which the screens' reads depend on, so a list or a conversation
 * redraws when a customer writes; Settings and forms keep what is being typed.
 *
 * Presence (which conversation each agent has open, and whether they are writing a reply or a
 * note) is the node's presence channel, kept in memory and never in the desk's log. From core
 * 1.0.3 the customer takes part too
 * (https://calimero-network.github.io/core/protocol/presence/#visitors): an agent writing a
 * reply addresses their entry `to` the customer's visitor key, so the widget shows them typing,
 * and the widget's own entry (`visitor:<key>`) says when the customer types. A node before
 * cluster version 1.0.3 refuses `to` (`409 FEATURE_NOT_ACTIVE`): the console then publishes
 * without it, and a reply's "is typing" goes through the desk (`typing`), as before.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useToast } from '@calimero-network/mero-design';

import { presenceValue } from '../shared/util';
import { unsupported } from '../shared/live';
import type { AgentBackend, PresenceEntry } from '../shared/backend';
import { short } from './format';
import type { Counts, DeskSettings, Here, Inbox, Typing } from './types';
import type { VisitorHere } from '../shared/live';

export interface HereEntry extends Here {
  at: number;
}

export interface DeskValue {
  be: AgentBackend;
  /** The desk's name, as its organization lists it (or the devserver repo). */
  deskName: string;
  settings: DeskSettings | null;
  /** The desk refused this account, or could not be reached. */
  settingsError: string | null;
  reloadSettings: () => Promise<void>;
  /** An agent as people see them: the desk's name for them, else the organization's, else the account. */
  nameOf: (account: string | null | undefined) => string;
  /** The account has a real name (not a shortened id). */
  hasName: (account: string) => boolean;
  counts: Counts;
  /** Bumped by every live change: reads that depend on it redraw. */
  version: number;
  /** Ask every read to redraw now (after this console changed something). */
  refresh: () => void;
  live: boolean;
  /** Other agents' presence: account -> what they have open. */
  here: Map<string, HereEntry>;
  othersOn: (conv: string | null) => [string, HereEntry][];
  /**
   * Says which conversation this console has open, and whether its agent is writing; `customer`
   * (a visitor key) also shows a reply being written to that customer.
   */
  publishHere: (conv: string | null, writing?: Here['writing'], customer?: string) => void;
  /** Whether this cluster takes presence addressed to a customer (`to`); unknown until tried. */
  addressesCustomers: boolean | undefined;
  /** Whether the customer (`requester`, a visitor key) is typing in `conv`, through presence. */
  customerTyping: (conv: string, requester: string) => boolean;
  /**
   * Whether the customer's widget is on presence now (cluster version 1.0.3): it then also hears the
   * entries addressed to it, so a reply being written needs no `typing` call.
   */
  customerHere: (requester: string) => boolean;
  /** Who is typing in each conversation (from views and Typing events): conv -> name -> until. */
  typing: Map<string, Map<string, number>>;
  setTyping: (conv: string, list: Typing[]) => void;
  /** The conversation this console shows; live events about it redraw it instead of a toast. */
  setCurrent: (conv: string | null) => void;
  /** Bumped when someone types in the open conversation: the pane re-reads who. */
  typingPing: number;
  available: boolean;
  setAvailable: (on: boolean) => Promise<void>;
}

const DeskContext = createContext<DeskValue | null>(null);

/** How the node names a public link visitor's presence entry: `visitor:<key>`. */
const VISITOR = 'visitor:';
/** A visitor's key: 64 lowercase hex (an agent-made ticket's requester is `agent:<account>`). */
const VISITOR_KEY = /^[0-9a-f]{64}$/;

export function useDesk(): DeskValue {
  const v = useContext(DeskContext);
  if (!v) throw new Error('useDesk outside <DeskProvider>');
  return v;
}

/** A read that redraws on every live change (and when `deps` change). */
export function useDeskView<T>(
  method: string | null,
  args: Record<string, unknown>,
  deps: unknown[] = [],
): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const { be, version } = useDesk();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify(args);
  useEffect(() => {
    if (!method) {
      setData(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    be.view<T>(method, JSON.parse(key) as Record<string, unknown>)
      .then((r) => {
        if (!live) return;
        setData(r);
        setError(null);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [be, method, key, version, nonce, ...deps]);
  return { data, error, loading, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

export function DeskProvider({
  be,
  deskName,
  memberNames,
  onAgentsChanged,
  children,
}: {
  be: AgentBackend;
  deskName: string;
  /** Names the organization keeps (cluster), read by the caller; the devserver has none. */
  memberNames?: Map<string, string>;
  /** An agent this console has no name for is here: the caller re-reads the organization's agents. */
  onAgentsChanged?: () => void;
  children: ReactNode;
}) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [settings, setSettings] = useState<DeskSettings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [orgNames, setOrgNames] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Counts>({});
  const [version, setVersion] = useState(0);
  const [live, setLive] = useState(false);
  const [here, setHere] = useState<Map<string, HereEntry>>(new Map());
  // Customers' presence (cluster version 1.0.3): visitor key -> what their widget says.
  const [customers, setCustomers] = useState<Map<string, VisitorHere & { at: number }>>(new Map());
  const [addressesCustomers, setAddressesCustomers] = useState<boolean | undefined>(undefined);
  const [typing, setTypingMap] = useState<Map<string, Map<string, number>>>(new Map());
  const [typingPing, setTypingPing] = useState(0);
  const current = useRef<string | null>(null);
  const meRef = useRef<string>('');

  const reloadSettings = useCallback(async () => {
    try {
      const s = await be.view<DeskSettings>('settings', {});
      setSettings(s);
      setSettingsError(null);
    } catch (e) {
      setSettingsError(e instanceof Error ? e.message : String(e));
    }
  }, [be]);

  // The desk answers first: who this agent is, what they may change. Then their name: an agent
  // the desk knows no name for, but the organization does, gets it copied into the desk,
  // because customers cannot read the organization.
  useEffect(() => {
    let live = true;
    setSettings(null);
    setSettingsError(null);
    void (async () => {
      const names = await be.orgNames().catch(() => ({}) as Record<string, string>);
      if (!live) return;
      setOrgNames(names);
      let s: DeskSettings;
      try {
        s = await be.view<DeskSettings>('settings', {});
      } catch (e) {
        if (live) setSettingsError(e instanceof Error ? e.message : String(e));
        return;
      }
      const known = names[s.me] || memberNames?.get(s.me);
      if (!s.names[s.me] && known) {
        await be.call('setMyName', { name: known }).catch(() => {});
        s = { ...s, names: { ...s.names, [s.me]: known } };
      }
      if (live) setSettings(s);
    })();
    return () => {
      live = false;
    };
    // `memberNames` is read once per desk: a name set later is copied on the next open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [be]);
  meRef.current = settings?.me ?? '';
  // The desk has answered. The counts and the event stream wait for it, but not for each
  // re-read of the settings after: a name or availability change would restart the stream.
  const ready = settings !== null;

  // The inbox counts the sidebar shows, on every change.
  useEffect(() => {
    if (!ready) return;
    let live = true;
    be.view<Inbox>('inbox', { filter: 'open', cursor: null })
      .then((r) => live && setCounts(r.counts))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [be, ready, version]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // Live events: lists and conversations redraw (debounced), and a toast says what came in.
  useEffect(() => {
    if (!ready) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(t);
      t = setTimeout(() => setVersion((v) => v + 1), 250);
    };
    const stop = be.events(
      (name, d) => {
        const id = String(d.id ?? '');
        const show = (description: string) => toastRef.current.show({ variant: 'info', description });
        if (name === 'Started') {
          show(`New ${String(d.kind ?? 'conversation')} #${id}`);
          soon();
        } else if (name === 'Message') {
          if (d.kind === 'customer' && id !== current.current) show(`New message in #${id}`);
          if (d.kind === 'customer') {
            // The customer sent: their typing is over.
            setTypingMap((m) => {
              const conv = m.get(id);
              if (!conv) return m;
              const next = new Map(m);
              next.set(id, new Map([...conv].filter(([k]) => k.includes('@'))));
              return next;
            });
          }
          soon();
        } else if (name === 'Rated') {
          show(`#${id} rated ${d.rating === 'good' ? 'good' : 'bad'}`);
          soon();
        } else if (name === 'Typing') {
          if (d.who !== meRef.current && id === current.current) setTypingPing((n) => n + 1);
        } else if (name === 'Updated' || name === 'Deleted' || name === 'Article') {
          soon();
        }
      },
      (on) => setLive(on),
    );
    return () => {
      clearTimeout(t);
      stop();
    };
  }, [be, ready]);

  // Presence: other agents' consoles.
  useEffect(() => {
    if (!settings) return;
    const me = settings.me;
    setHere(new Map());
    setCustomers(new Map());
    const stop = be.presence.stream((kind, data) => {
      const list = ((kind === 'snapshot' ? data : [data]) as PresenceEntry[]) || [];
      // A customer's widget publishes as `visitor:<key>` (cluster version 1.0.3); everyone else is an agent.
      const isVisitor = (e: PresenceEntry) => e.account.startsWith(VISITOR);
      setHere((prev) => {
        const next = kind === 'snapshot' ? new Map<string, HereEntry>() : new Map(prev);
        for (const e of list) {
          if (!e || e.account === me || isVisitor(e)) continue;
          const v = presenceValue(e.state) as Here | null;
          if (v) next.set(e.account, { ...v, at: Date.now() });
          else next.delete(e.account);
        }
        return next;
      });
      setCustomers((prev) => {
        const next = kind === 'snapshot' ? new Map<string, VisitorHere & { at: number }>() : new Map(prev);
        for (const e of list) {
          if (!e || !isVisitor(e)) continue;
          const key = e.account.slice(VISITOR.length);
          const v = presenceValue(e.state) as VisitorHere | null;
          if (v) next.set(key, { ...v, at: Date.now() });
          else next.delete(key);
        }
        return next;
      });
    });
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [be, settings?.me]);

  // An agent here with no name yet: one who joined after this console loaded, or who is still
  // giving their name (an invited agent names themselves after signing up). Read the names now,
  // then every 10 s until they have one. Presence itself does not say when a name is set: an
  // agent who stays put sends only heartbeats, which the stream does not repeat.
  const unnamed = useMemo(
    () => [...here.keys()].some((a) => !settings?.names[a] && !orgNames[a] && !memberNames?.get(a)),
    [here, settings, orgNames, memberNames],
  );
  useEffect(() => {
    if (!unnamed) return;
    const read = () => {
      void reloadSettings();
      void be.orgNames().then(setOrgNames).catch(() => {});
      onAgentsChanged?.();
    };
    read();
    const t = setInterval(read, 10000);
    return () => clearInterval(t);
    // `onAgentsChanged` is the caller's; a new function each render is the same request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unnamed, be, reloadSettings]);

  // What this console publishes. The node drops an entry not refreshed for 7 s; a writing flag
  // lapses after 6 s of quiet.
  // `to` rides with the state: a heartbeat repeats both, as the node expects.
  const mine = useRef<(Here & { to: string[] }) | null>(null);
  const lastKey = useRef(0);
  const canAddress = useRef<boolean | undefined>(undefined);
  const publishHere = useCallback(
    (conv: string | null, writing: Here['writing'] = null, customer?: string) => {
      if (!be.desk) return;
      if (writing) lastKey.current = Date.now();
      // Only a reply is shown to the customer, never a note; and only to a visitor's key.
      const to = writing === 'reply' && customer && VISITOR_KEY.test(customer) && canAddress.current !== false ? [customer] : [];
      const next = { conv: conv ? String(conv) : null, writing, to };
      const m = mine.current;
      if (m && m.conv === next.conv && m.writing === next.writing && m.to.join() === to.join()) return;
      mine.current = next;
      // The customer sees the agent's name, never their account.
      const state = (n: typeof next) => (n.conv ? { conv: n.conv, writing: n.writing, ...(n.to.length ? { name: nameRef.current } : {}) } : null);
      be.presence.publish(state(next), false, to).then(
        () => {
          if (to.length && canAddress.current !== true) {
            canAddress.current = true;
            setAddressesCustomers(true);
          }
        },
        (e: unknown) => {
          if (!to.length || !unsupported(e)) return;
          // A cluster before 1.0.3: the same state, addressed to no one.
          canAddress.current = false;
          setAddressesCustomers(false);
          if (mine.current === next) {
            next.to = [];
            be.presence.publish(state(next)).catch(() => {});
          }
        },
      );
    },
    [be],
  );
  const nameRef = useRef('Support');
  useEffect(() => {
    const t = setInterval(() => {
      const m = mine.current;
      if (m?.writing && Date.now() - lastKey.current > 6000) publishHere(m.conv, null);
      const h = mine.current;
      if (h?.conv) {
        const state = { conv: h.conv, writing: h.writing, ...(h.to.length ? { name: nameRef.current } : {}) };
        be.presence.publish(state, true, h.to).catch(() => {});
      }
    }, 3000);
    return () => {
      clearInterval(t);
      // Leaving this desk: this agent is in no conversation of it.
      if (mine.current?.conv) be.presence.publish(null).catch(() => {});
      mine.current = null;
    };
  }, [be, publishHere]);

  // A customer's typing lasts while their entry says so and was heard in the last 7 s.
  const customerTyping = useCallback(
    (conv: string, requester: string) => {
      const v = customers.get(requester);
      return Boolean(v && v.typing && String(v.conv) === String(conv) && Date.now() - v.at < 7000);
    },
    [customers],
  );

  const customerHere = useCallback((requester: string) => customers.has(requester), [customers]);

  const othersOn = useCallback(
    (conv: string | null) => (conv ? [...here].filter(([, v]) => String(v.conv) === String(conv)) : []),
    [here],
  );

  const setTyping = useCallback((conv: string, list: Typing[]) => {
    setTypingMap((m) => {
      const next = new Map(m);
      next.set(String(conv), new Map(list.map((t) => [t.name, Number(t.until)])));
      return next;
    });
  }, []);

  const setCurrent = useCallback((conv: string | null) => {
    current.current = conv;
  }, []);

  const nameOf = useCallback(
    (a: string | null | undefined) =>
      (a && (settings?.names[a] || orgNames[a] || memberNames?.get(a))) || short(a),
    [settings, orgNames, memberNames],
  );
  const hasName = useCallback(
    (a: string) => Boolean(settings?.names[a] || orgNames[a] || memberNames?.get(a)),
    [settings, orgNames, memberNames],
  );

  // What customers call this agent: the desk's name for them, as in its replies, else "Support".
  nameRef.current = (settings && settings.names[settings.me]) || 'Support';

  const available = Boolean(settings && settings.available.includes(settings.me));
  const setAvailable = useCallback(
    async (on: boolean) => {
      await be.call('setAvailable', { available: on });
      toastRef.current.show({ variant: 'success', description: on ? "You'll get new chats" : "You won't get new chats" });
      await reloadSettings();
    },
    [be, reloadSettings],
  );

  const value = useMemo<DeskValue>(
    () => ({
      be,
      deskName,
      settings,
      settingsError,
      reloadSettings,
      nameOf,
      hasName,
      counts,
      version,
      refresh,
      live,
      here,
      othersOn,
      publishHere,
      addressesCustomers,
      customerTyping,
      customerHere,
      typing,
      setTyping,
      setCurrent,
      typingPing,
      available,
      setAvailable,
    }),
    [be, deskName, settings, settingsError, reloadSettings, nameOf, hasName, counts, version, refresh, live, here, othersOn, publishHere, addressesCustomers, customerTyping, customerHere, typing, setTyping, setCurrent, typingPing, available, setAvailable],
  );
  return <DeskContext.Provider value={value}>{children}</DeskContext.Provider>;
}
