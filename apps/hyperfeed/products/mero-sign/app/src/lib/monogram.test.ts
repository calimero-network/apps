import { describe, expect, it } from 'vitest';
import { initials } from './monogram';

describe('monogram', () => {
  it('takes the first letters of the first two words', () => {
    expect(initials('Acme Legal')).toBe('AL');
    expect(initials('fundraising')).toBe('F');
    expect(initials('Contractor agreement — R. Patel')).toBe('CA');
    expect(initials('  ')).toBe('·');
  });
});
