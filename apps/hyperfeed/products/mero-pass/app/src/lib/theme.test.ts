import { themeInitProblems } from '@calimero-apps/glass/testing';
import { expect, it } from 'vitest';

import page from '../../index.html?raw';
import init from '../../public/theme-init.js?raw';
import { themeChoice } from './theme';

it('the first paint is in the theme the store will show', () => {
  expect(themeInitProblems(themeChoice, { page, init })).toEqual([]);
});
