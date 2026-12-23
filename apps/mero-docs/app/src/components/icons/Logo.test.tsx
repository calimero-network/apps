import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LogoWithText } from './Logo';

describe('LogoWithText', () => {
  it('renders the Calimero Docs brand name', () => {
    const view = renderToStaticMarkup(<LogoWithText />);

    expect(view).toContain('Calimero Docs');
    expect(view).not.toContain('MeroDocs');
  });
});
