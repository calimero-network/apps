import { describe, it, expect } from 'vitest';
import type { IssueView } from '../tracker';
import { buildIssuePrompt } from './issuePrompt';

const issue: IssueView = {
  id: 'issue-1', kind: 'Bug', title: 'Login fails', summary: 'Users cannot log in', impact: 'Blocks all users',
  repro: 'Open app, click login', resolution_criteria: 'Login succeeds', status: 'Open', priority: 'high',
  assignee: null, due: '2027-03-01', labels: ['auth'], created_by: 'a', created_at: 1,
};

describe('buildIssuePrompt', () => {
  it('carries everything the issue says', () => {
    const prompt = buildIssuePrompt(issue, 'https://example.com');
    for (const part of ['# Login fails', 'Type: Bug', 'Due: 2027-03-01', 'Labels: auth', 'Project: https://example.com',
      '## Description\nUsers cannot log in', '## Steps to reproduce\nOpen app, click login', '## Done when\nLogin succeeds', 'Reproduce it first'])
      expect(prompt).toContain(part);
  });

  it('leaves out what is blank, and asks for a task as a task', () => {
    const prompt = buildIssuePrompt({ ...issue, kind: 'Task', summary: '', impact: ' ', repro: '', resolution_criteria: '', due: null, labels: [] });
    expect(prompt.match(/^## .*/gm)).toEqual(['## What to do']);
    expect(prompt).not.toMatch(/Due|Labels|Project|bug|Done when/);
  });
});
