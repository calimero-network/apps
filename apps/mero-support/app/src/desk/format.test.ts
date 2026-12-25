import { describe, expect, it } from 'vitest';

import { consoleRoute } from './format';
import { embedCode, widgetLoaderUrl, widgetUnframeable } from './embed';

describe('old console links', () => {
  // Agents bookmarked these and other tools link to them: each must open the same thing.
  it.each([
    ['', ''],
    ['#/', ''],
    ['#/open', 'inbox/open'],
    ['#/open/12', 'inbox/open/12'],
    ['#/mine/7?q=refund', 'inbox/mine/7'],
    ['#/all/3', 'inbox/all/3'],
    ['#/kb', 'kb'],
    ['#/kb/4', 'kb/4'],
    ['#/kb/new', 'kb/new'],
    ['#/reports', 'reports'],
    ['#/settings', 'settings'],
    ['#/new', 'inbox/open?new=1'],
    ['#/search?q=refund%20policy', 'search?q=refund%20policy'],
    ['#/nonsense/9', ''],
  ])('%s opens %s', (hash, route) => {
    expect(consoleRoute(hash)).toBe(route);
  });
});

describe('embed code', () => {
  // The node's own app host: {label}.{domain}, label the 52-letter base32 of the app id.
  const served = 'https://5llkxnflchbv4mc2kf4ey72dxx5gmepkahs4eer2lzyztq2erziq.apps.example.com';
  it('loads the widget from where this frontend is served', () => {
    expect(widgetLoaderUrl({ href: 'https://support.example.com/app/console', origin: 'https://support.example.com' }, '')).toBe(
      'https://support.example.com/widget/widget.js',
    );
    expect(widgetUnframeable({ href: 'https://support.example.com/app/settings' }, '')).toBe(false);
    expect(embedCode('https://x/widget/widget.js', 'desk1', 'tok')).toBe(
      '<script src="https://x/widget/widget.js" data-desk="desk1" data-link="tok" async></script>',
    );
  });
  // A website cannot frame the node's own page (`frame-ancestors 'self'`): the embed code made on
  // the console the node serves loaded a widget no website could show.
  it('names the widget host the build gives when the node serves the console', () => {
    const href = `${served}/0.1.0/app/settings`;
    expect(widgetLoaderUrl({ href, origin: served }, 'https://support.example.com')).toBe('https://support.example.com/widget/widget.js');
    expect(widgetLoaderUrl({ href, origin: served }, 'https://example.com/support/')).toBe('https://example.com/support/widget/widget.js');
    expect(widgetUnframeable({ href }, 'https://support.example.com')).toBe(false);
  });
  it('says so when the node serves the console and the build names no widget host', () => {
    expect(widgetUnframeable({ href: `${served}/0.1.0/app/settings` }, '')).toBe(true);
  });
});
