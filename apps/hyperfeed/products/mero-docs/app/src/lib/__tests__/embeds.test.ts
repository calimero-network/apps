import { describe, expect, it } from 'vitest';
import { typedLink } from '../embeds';

describe('typedLink', () => {
  it('reads a web address, with or without its https://', () => {
    expect(typedLink(' https://example.com/a?b=c#d ')).toBe('https://example.com/a?b=c#d');
    expect(typedLink('HTTP://Example.com')).toBe('http://example.com/');
    expect(typedLink('example.com/a')).toBe('https://example.com/a');
    expect(typedLink('example.com:8443')).toBe('https://example.com:8443/');
    expect(typedLink('https://exämple.com/ü')).toBe('https://xn--exmple-cua.com/%C3%BC');
  });

  it('is null for anything else', () => {
    for (const text of [
      '',
      'notes',
      'see https://example.com',
      'https://example.com and more',
      'javascript:alert(1)', // eslint-disable-line no-script-url
      'data:text/html,x',
      'mailto:a@example.com',
      'https://bank.example@evil.example/',
      `https://example.com/${'a'.repeat(2048)}`,
    ])
      expect(typedLink(text)).toBeNull();
  });
});
