// Turns the address of a sheet or a board into its live view. A page may read
// only its own app, so the other app's page does it: it opens at the address in
// a small window, sends what the address names under the embed's id, and closes
// itself. This module keeps how each of those is going, by embed id, for as long
// as the page is open: the person may move on to another document meanwhile.

import { useSyncExternalStore } from 'react';
import { EMBED_HASH, appOrigins, offerEmbed, parsePlace, placeKey, type AppPlace, type Target } from '@calimero-apps/connect';
import { EMBED_APPS, EMBED_KINDS, EMBED_PACKAGES, devPages, type EmbedKind } from './embeds';

/** A sheet or a board an address names. */
export interface FoundPlace {
  kind: EmbedKind;
  place: AppPlace;
  /** The address, without anything else it carried. */
  href: string;
}

/** What `text` names, when it is exactly one address of a sheet or a board on this cluster. */
export function findPlace(text: string, target: Target | null): FoundPlace | null {
  for (const kind of EMBED_KINDS) {
    const pkg = EMBED_PACKAGES[kind];
    const found = parsePlace(text, pkg, appOrigins(pkg, window.location.href, target, devPages()));
    if (found) return { kind, ...found };
  }
  return null;
}

/** Where in Docs the view goes. */
export interface Spot {
  docs: string;
  org: string;
  /** The document's or folder's title, which the other app lists it under. */
  title: string;
  /** The address was already there, left by anyone who edits: the other app asks before it shows it. */
  ask?: boolean;
}

export type Showing =
  | { state: 'asking'; app: string }
  /** The browser opened no window: it takes a click. */
  | { state: 'blocked'; app: string }
  | { state: 'failed'; app: string; why: string };

/** Long enough to sign in there first. */
export const ANSWER_MS = 180_000;
const CLOSED_CHECK_MS = 1_000;
/** The window closes itself right after it answers: on a busy page it is seen closed before that answer is read. */
const LAST_WORDS_MS = 2_000;
/** How long it still counts as on its way once sent: this page has yet to read it. */
const LANDS_MS = 5_000;
const WINDOW = 'popup,width=520,height=640';

const showing = new Map<string, Showing>();
const listeners = new Set<() => void>();
function set(embed: string, now: Showing | null): void {
  if (now) showing.set(embed, now);
  else showing.delete(embed);
  listeners.forEach((changed) => changed());
}
const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => void listeners.delete(changed);
};

/** How showing `embed` is going, when this page asked for it. */
export const useShowing = (embed: string): Showing | undefined => useSyncExternalStore(subscribe, () => showing.get(embed));

/**
 * Asks the other app's page for what `found` names. Call it from the paste or
 * the click itself: a browser opens a window from nothing else. `mint` gives the
 * embed to fill, made for that app alone. Answers its id at once; `onShown`
 * hears when the view is there.
 */
export function showPlace(
  { kind, place, href }: FoundPlace,
  spot: Spot,
  target: Target | null,
  mint: () => Promise<string>,
  onShown: (name: string, embed: string) => void,
): Promise<string> {
  const app = EMBED_APPS[kind];
  const popup = window.open(`${href}${EMBED_HASH}`, '_blank', WINDOW);
  return mint().then(
    (embed) => {
      if (!popup) {
        set(embed, { state: 'blocked', app });
        return embed;
      }
      const asking: Showing = { state: 'asking', app };
      set(embed, asking);
      const ended = new AbortController();
      const end = (now: Showing) => {
        if (ended.signal.aborted) return;
        ended.abort();
        clearInterval(closed);
        clearTimeout(late);
        clearTimeout(unanswered);
        set(embed, now);
      };
      const failed = (why: string) => end({ state: 'failed', app, why });
      let unanswered: ReturnType<typeof setTimeout> | undefined;
      const closed = setInterval(() => {
        if (!popup.closed) return;
        clearInterval(closed);
        unanswered = setTimeout(() => failed(`${app} was closed before it could show this.`), LAST_WORDS_MS);
      }, CLOSED_CHECK_MS);
      const late = setTimeout(() => {
        failed(`${app} did not answer.`);
        popup.close();
      }, ANSWER_MS);
      offerEmbed(
        popup,
        appOrigins(EMBED_PACKAGES[kind], window.location.href, target, devPages()),
        { docs: spot.docs, embed, org: spot.org, document: spot.title, at: placeKey(place), ...(spot.ask && { ask: true }) },
        (answer) => {
          if ('failed' in answer) return failed(answer.failed);
          end(asking);
          setTimeout(() => showing.get(embed) === asking && set(embed, null), LANDS_MS);
          onShown(answer.name, embed);
        },
        ended.signal,
      );
      return embed;
    },
    (cause: unknown) => {
      popup?.close();
      throw cause;
    },
  );
}
