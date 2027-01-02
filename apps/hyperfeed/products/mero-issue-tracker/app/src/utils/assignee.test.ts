import { describe, expect, it } from 'vitest';
import { assigneeOf, assigneeValues } from './assignee';

const names = new Map([['acc-ann', 'Ann'], ['acc-bob', 'Bob'], ['acc-sam1', 'Sam'], ['acc-sam2', 'Sam']]);

describe('assigneeOf', () => {
  it('stores the account of the member a name means', () => {
    expect(assigneeOf(' bob ', names)).toBe('acc-bob');
    expect(assigneeOf('acc-bob', names)).toBe('acc-bob');
  });
  it('keeps text that names nobody, or two people', () => {
    expect(assigneeOf('vendor', names)).toBe('vendor');
    expect(assigneeOf('Sam', names)).toBe('Sam');
    expect(assigneeOf(' ', names)).toBe('');
  });
});

it('a person is found by their account and by the name earlier issues hold', () => {
  expect(assigneeValues('acc-bob', names)).toEqual(['acc-bob', 'Bob']);
  expect(assigneeValues('Bob', names)).toEqual(['acc-bob', 'Bob']);
  expect(assigneeValues('vendor', names)).toEqual(['vendor']);
  expect(assigneeValues('', names)).toEqual([]);
});
