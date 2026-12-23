import { afterEach, describe, expect, it } from 'vitest';
import {
  appPath,
  docUrl,
  homeUrl,
  parseAppPath,
  readReturnTo,
  saveReturnTo,
  type AppRoute,
} from '../routes';

function parse(url: string): AppRoute | null {
  const u = new URL(url, 'http://x');
  return parseAppPath(u.pathname, u.hash);
}

afterEach(() => {
  sessionStorage.clear();
});

describe('appPath and parseAppPath', () => {
  const shapes: AppRoute[] = [
    { ws: 'ws1' },
    { ws: 'ws1', settings: true },
    { ws: 'ws1', folder: 'f1' },
    { ws: 'ws1', folder: 'f1', doc: 'doc-3' },
    { ws: 'ws1', folder: 'f1', doc: 'doc-3', block: 'blk-9' },
    { ws: 'ws1', folder: 'f1', doc: 'doc-3', comments: true },
    // `doc-<nonce>-<account>-<device tag>`, as the docs contract mints it.
    { ws: 'ws1', folder: 'f1', doc: `doc-f465b9a16a9e786e-${'a1'.repeat(32)}-edededed` },
    // Ids are opaque, so reserved characters must survive as one segment.
    { ws: 'a/b', folder: 'c d', doc: 'e#f?g', block: 'h&i=j' },
  ];

  for (const route of shapes) {
    it(`round-trips ${JSON.stringify(route)}`, () => {
      const path = appPath(route);
      expect(path.startsWith('/app/')).toBe(true);
      expect(parse(path)).toEqual(route);
    });
  }

  it('writes the documented shapes', () => {
    expect(appPath({ ws: 'w' })).toBe('/app/w');
    expect(appPath({ ws: 'w', settings: true })).toBe('/app/w/settings');
    expect(appPath({ ws: 'w', folder: 'f' })).toBe('/app/w/f/f');
    expect(appPath({ ws: 'w', folder: 'f', doc: 'd' })).toBe('/app/w/f/f/d/d');
    expect(appPath({ ws: 'w', folder: 'f', doc: 'd', block: 'b' })).toBe(
      '/app/w/f/f/d/d#b=b',
    );
  });

  it('drops a block that has no doc to live in', () => {
    expect(appPath({ ws: 'w', folder: 'f', block: 'b' })).toBe('/app/w/f/f');
  });

  it('is null outside /app/<ws>', () => {
    expect(parse('/')).toBeNull();
    expect(parse('/app')).toBeNull();
    expect(parse('/app/')).toBeNull();
    expect(parse('/apps/w')).toBeNull();
    expect(parse('/join')).toBeNull();
  });

  it('is null when the workspace segment is not valid percent-encoding', () => {
    expect(parse('/app/%E0%A4%A')).toBeNull();
  });

  it('treats a truncated or unknown path as the workspace Home', () => {
    expect(parse('/app/w/f')).toEqual({ ws: 'w' });
    expect(parse('/app/w/nope')).toEqual({ ws: 'w' });
    expect(parse('/app/w/f/%E0%A4%A')).toEqual({ ws: 'w' });
  });

  it('keeps the folder when the doc part is truncated or malformed', () => {
    expect(parse('/app/w/f/f1/d')).toEqual({ ws: 'w', folder: 'f1' });
    expect(parse('/app/w/f/f1/x/doc-1')).toEqual({ ws: 'w', folder: 'f1' });
    expect(parse('/app/w/f/f1/d/%E0%A4%A')).toEqual({ ws: 'w', folder: 'f1' });
  });

  it('tolerates a trailing or doubled slash', () => {
    expect(parse('/app/w/f/f1/')).toEqual({ ws: 'w', folder: 'f1' });
    expect(parse('/app//w//settings')).toEqual({ ws: 'w', settings: true });
  });

  it('reads the block only from a b= hash and only on a doc', () => {
    expect(parse('/app/w/f/f1/d/d1#b=')).toEqual({ ws: 'w', folder: 'f1', doc: 'd1' });
    expect(parse('/app/w/f/f1/d/d1#access_token=t')).toEqual({
      ws: 'w',
      folder: 'f1',
      doc: 'd1',
    });
    expect(parse('/app/w/f/f1#b=blk')).toEqual({ ws: 'w', folder: 'f1' });
  });
});

describe('docUrl', () => {
  it('is absolute on this origin and carries the block', () => {
    expect(docUrl('w', 'f', 'doc-1', 'b1')).toBe(
      `${window.location.origin}/app/w/f/f/d/doc-1#b=b1`,
    );
    expect(docUrl('w', 'f', 'doc-1')).toBe(
      `${window.location.origin}/app/w/f/f/d/doc-1`,
    );
  });
});

describe('homeUrl', () => {
  it('is absolute on this origin and carries the search', () => {
    expect(homeUrl('w', 'tag=design')).toBe(
      `${window.location.origin}/app/w?tag=design`,
    );
    expect(homeUrl('w', '')).toBe(`${window.location.origin}/app/w`);
  });
});

describe('returnTo', () => {
  it('gives back an app path with its search and hash', () => {
    saveReturnTo('/app/w/f/f1/d/d1?node=2#b=blk');
    expect(readReturnTo()).toBe('/app/w/f/f1/d/d1?node=2#b=blk');
  });

  it('is null when nothing was saved', () => {
    expect(readReturnTo()).toBeNull();
  });

  // Settings is a screen inside a workspace, not somewhere to land after sign-in.
  it('saves a settings page as its workspace Home', () => {
    saveReturnTo('/app/w/settings?node=2');
    expect(readReturnTo()).toBe('/app/w?node=2');
  });

  // The user's own last page belongs to the node it was on; a link does not.
  it('gives back the own last page only on the node it was on', () => {
    saveReturnTo('/app/w/f/f1', 'http://n1');
    expect(readReturnTo('http://n1')).toBe('/app/w/f/f1');
    expect(readReturnTo('http://n2')).toBeNull();
  });

  it('drops an own last page whose node is unknown', () => {
    saveReturnTo('/app/w/f/f1', null);
    expect(readReturnTo('http://n1')).toBeNull();
  });

  it('gives back a link on any node', () => {
    saveReturnTo('/app/w/f/f1', 'http://n1');
    saveReturnTo('/app/x');
    expect(readReturnTo('http://n2')).toBe('/app/x');
  });

  it('refuses anything outside the app', () => {
    for (const bad of ['//evil.example/app/w', 'https://evil.example/app/w', '/join?x', '/application']) {
      sessionStorage.setItem('mero-drive:returnTo', bad);
      expect(readReturnTo()).toBeNull();
    }
  });
});
