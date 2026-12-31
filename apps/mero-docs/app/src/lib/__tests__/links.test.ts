import { describe, expect, it } from 'vitest';
import {
  KNOWN_APP_ORIGINS,
  memberHref,
  pageHere,
  parseDocHref,
  parseMemberHref,
} from '../links';
import { appPath } from '../routes';

const ORIGIN = 'http://localhost:5173';
// eslint-disable-next-line no-script-url -- a hostile href the parser must reject
const SCRIPT_HREF = 'javascript:alert(1)';

describe('parseDocHref (L-15)', () => {
  it('reads a relative doc path', () => {
    expect(parseDocHref('/app/w1/f/f1/d/d1', ORIGIN)).toEqual({
      ws: 'w1',
      folder: 'f1',
      doc: 'd1',
    });
  });

  it('reads a doc id as the docs contract mints it', () => {
    const doc = `doc-f465b9a16a9e786e-${'a1'.repeat(32)}-edededed`;
    expect(
      parseDocHref(`${ORIGIN}/app/w1/f/f1/d/${doc}#b=blk-9`, ORIGIN),
    ).toEqual({
      ws: 'w1',
      folder: 'f1',
      doc,
      block: 'blk-9',
    });
  });

  it('reads a section link', () => {
    expect(parseDocHref('/app/w1/f/f1/d/d1#b=blk-9', ORIGIN)).toEqual({
      ws: 'w1',
      folder: 'f1',
      doc: 'd1',
      block: 'blk-9',
    });
  });

  it('accepts the current origin and the deployed app', () => {
    const target = { ws: 'w1', folder: 'f1', doc: 'd1' };
    expect(parseDocHref(`${ORIGIN}/app/w1/f/f1/d/d1`, ORIGIN)).toEqual(target);
    expect(
      parseDocHref(`${KNOWN_APP_ORIGINS[0]}/app/w1/f/f1/d/d1`, ORIGIN),
    ).toEqual(target);
    expect(KNOWN_APP_ORIGINS).toEqual(['https://docs.hyperfeed.me']);
  });

  it('reads the link the phone apps share', () => {
    expect(
      parseDocHref('https://docs.hyperfeed.me/#/app/w1/f/f1/d/d1?b=b9', ORIGIN),
    ).toEqual({ ws: 'w1', folder: 'f1', doc: 'd1', block: 'b9' });
  });

  it('keeps a link to another workspace, so its card can say so (L-22)', () => {
    expect(parseDocHref('/app/other/f/f1/d/d1', ORIGIN)?.ws).toBe('other');
  });

  it('decodes ids and ignores the query string', () => {
    expect(
      parseDocHref('/app/a%2Fb/f/c%20d/d/e%23f?node=http://n1#b=h%26i', ORIGIN),
    ).toEqual({ ws: 'a/b', folder: 'c d', doc: 'e#f', block: 'h&i' });
  });

  it('rejects other origins and schemes', () => {
    for (const href of [
      'https://evil.example/app/w1/f/f1/d/d1',
      'http://docs.hyperfeed.me/app/w1/f/f1/d/d1',
      '//evil.example/app/w1/f/f1/d/d1',
      'http://localhost:3000/app/w1/f/f1/d/d1',
      SCRIPT_HREF,
      'mailto:a@b.c',
    ]) {
      expect({ href, target: parseDocHref(href, ORIGIN) }).toEqual({
        href,
        target: null,
      });
    }
  });

  it('rejects paths that do not name a doc', () => {
    for (const href of [
      '/app',
      '/app/w1',
      '/app/w1/settings',
      '/app/w1/f/f1',
      '/app/w1/f/f1/d/',
      '/app/w1/f/f1/x/d1',
      '/docs/w1/f/f1/d/d1',
      '/app/w1/f/f1/d/%E0%A4%A',
      '',
    ]) {
      expect({ href, target: parseDocHref(href, ORIGIN) }).toEqual({
        href,
        target: null,
      });
    }
  });

  it('accepts an origin passed with a trailing slash or path', () => {
    const target = { ws: 'w1', folder: 'f1', doc: 'd1' };
    expect(parseDocHref('/app/w1/f/f1/d/d1', `${ORIGIN}/`)).toEqual(target);
    expect(
      parseDocHref(`${ORIGIN}/app/w1/f/f1/d/d1`, `${ORIGIN}/app/x`),
    ).toEqual(target);
  });

  it('rejects input that is not a URL', () => {
    expect(parseDocHref('http://[::1', ORIGIN)).toBeNull();
    expect(parseDocHref('/app/w1/f/f1/d/d1', 'not an origin')).toBeNull();
  });
});

describe('appPath', () => {
  it('writes a relative path that parses back', () => {
    const t = { ws: 'a/b', folder: 'c d', doc: 'e#f', block: 'h&i' };
    expect(appPath(t).startsWith('/app/')).toBe(true);
    expect(parseDocHref(appPath(t), ORIGIN)).toEqual(t);
    expect(appPath({ ws: 'w', folder: 'f', doc: 'd' })).toBe('/app/w/f/f/d/d');
  });
});

const MEMBER = 'ab'.repeat(32);

describe('memberHref and parseMemberHref', () => {
  it('writes a relative member path that parses back', () => {
    const t = { ws: 'w1', member: MEMBER };
    expect(memberHref(t)).toBe(`/app/w1/m/${MEMBER}`);
    expect(parseMemberHref(memberHref(t), ORIGIN)).toEqual(t);
    expect(parseMemberHref(`${ORIGIN}/app/w1/m/${MEMBER}`, ORIGIN)).toEqual(t);
    expect(
      parseMemberHref(`${KNOWN_APP_ORIGINS[0]}/app/a%2Fb/m/${MEMBER}`, ORIGIN),
    ).toEqual({ ws: 'a/b', member: MEMBER });
  });

  it('reads the account in lower case, as members are keyed', () => {
    expect(
      parseMemberHref(`/app/w1/m/${MEMBER.toUpperCase()}`, ORIGIN)?.member,
    ).toBe(MEMBER);
  });

  it('keeps the workspace, so a caller can refuse another one', () => {
    expect(parseMemberHref(`/app/other/m/${MEMBER}`, ORIGIN)?.ws).toBe('other');
  });

  it('rejects junk, doc links and other origins', () => {
    for (const href of [
      `/app/w1/m/${MEMBER.slice(1)}`,
      `/app/w1/m/${'z'.repeat(64)}`,
      `/app/w1/m/${MEMBER}/extra`,
      `/app/w1/m/`,
      `/app//m/${MEMBER}`,
      `/app/w1/f/f1/d/d1`,
      `/app/w1/x/${MEMBER}`,
      `https://evil.example/app/w1/m/${MEMBER}`,
      SCRIPT_HREF,
      'http://[::1',
      '',
    ]) {
      expect({ href, target: parseMemberHref(href, ORIGIN) }).toEqual({
        href,
        target: null,
      });
    }
  });

  it('is not a doc link', () => {
    expect(parseDocHref(`/app/w1/m/${MEMBER}`, ORIGIN)).toBeNull();
  });
});

describe('pageHere', () => {
  it('is the page of a doc or a folder on this origin, and of nothing else', () => {
    const at = (href: string) => pageHere(href, ORIGIN);
    expect(at(`${ORIGIN}/app/w1/f/f1/d/d1#b=b3`)).toBe('/app/w1/f/f1/d/d1#b=b3');
    expect(at(`${ORIGIN}/app/w1/f/f1`)).toBe('/app/w1/f/f1');
    for (const href of [
      `${ORIGIN}/app/w1`,
      `${ORIGIN}/about`,
      'https://evil.example/app/w1/f/f1',
      '/app/w1/f/f1',
      SCRIPT_HREF,
    ])
      expect(at(href)).toBeNull();
  });
});
