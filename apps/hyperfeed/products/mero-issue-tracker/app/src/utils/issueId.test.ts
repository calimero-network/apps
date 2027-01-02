import { expect, it } from 'vitest';
import { shortIssueId } from './issueId';

it('shortIssueId tells issues apart by their nonce, not their shared prefix', () => {
  expect(shortIssueId('issue-1792008980538-a1321d61')).toBe('a1321d');
  expect(shortIssueId('issue-1792008980999-ff00aa11')).toBe('ff00aa');
  expect(shortIssueId('custom-identifier-x')).toBe('custom-i');
  expect(shortIssueId('abc')).toBe('abc');
});
