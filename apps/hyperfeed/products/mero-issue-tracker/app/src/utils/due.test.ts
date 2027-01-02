import { describe, expect, it } from 'vitest';
import { dayOf, formatDay, isOverdue } from './due';

const NOON = new Date(2027, 2, 1, 12);

describe('due dates', () => {
  it('are overdue from the day after, never on the day, nor once done', () => {
    expect(dayOf(NOON)).toBe('2027-03-01');
    expect(isOverdue('2027-02-28', 'Open', NOON)).toBe(true);
    expect(isOverdue('2027-03-01', 'Open', NOON)).toBe(false);
    expect(isOverdue('2027-02-28', 'Done', NOON)).toBe(false);
    expect(isOverdue(null, 'Open', NOON)).toBe(false);
  });

  it('read as the day they name, whatever the time zone', () => {
    expect(formatDay('2027-03-01', NOON)).toMatch(/\b1\b/);
    expect(formatDay('2027-03-01', NOON)).not.toMatch(/2027/);
    expect(formatDay('2028-03-01', NOON)).toMatch(/2028/);
  });
});
