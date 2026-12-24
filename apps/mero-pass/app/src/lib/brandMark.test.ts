import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

// `?raw` rather than `node:fs`: this app's tsconfig has no Node types.
import favicon from '../../public/favicon.svg?raw';
import BrandMark from '../components/BrandMark';
import { MARK_BG, MARK_INK } from './brandMark';

/** The path data and shapes of an SVG, in order. */
const shapes = (svg: string) =>
  [...svg.matchAll(/<(path|circle|rect) [^>]*>/g)]
    .map(([shape]) => shape)
    .filter((shape) => !shape.includes('512'))
    .map((shape) => [...shape.matchAll(/ (d|cx|cy|r|x|y|width|height|rx|ry)="([^"]*)"/g)].map((m) => `${m[1]}=${m[2]}`).sort());

describe('the brand mark', () => {
  it('is the mark, in the colours, of the favicon', () => {
    expect(favicon).toContain(`fill="${MARK_BG}"`);
    expect(favicon).toContain(`stroke="${MARK_INK}"`);
    const drawn = shapes(renderToStaticMarkup(createElement(BrandMark)));
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn).toEqual(shapes(favicon));
  });
});
