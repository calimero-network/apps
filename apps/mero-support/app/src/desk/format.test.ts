import { describe, expect, it } from 'vitest';

import { consoleRoute } from './format';
import { embedCode, widgetLoaderUrl } from './embed';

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
  it('loads the widget from where this frontend is served, also under a node version path', () => {
    expect(widgetLoaderUrl({ href: 'https://support.example.com/app/console', origin: 'https://support.example.com' })).toBe(
      'https://support.example.com/widget/widget.js',
    );
    expect(embedCode('https://x/widget/widget.js', 'desk1', 'tok')).toBe(
      '<script src="https://x/widget/widget.js" data-desk="desk1" data-link="tok" async></script>',
    );
  });
});
