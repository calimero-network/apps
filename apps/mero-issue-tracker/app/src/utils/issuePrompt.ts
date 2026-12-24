import type { IssueView } from '../tracker';

const ASK: Record<string, string> = {
  Bug: 'Find the cause of this bug and fix it. Reproduce it first; if you cannot, say so and stop.',
  Task: 'Help me complete this task. Say what you would do first, then do it.',
  Request: 'Work out how to meet this request. If something important is unclear, ask before you start.',
};

/** An issue as a prompt for an AI assistant: what it says, without the sections left blank, and what to do with it. */
export function buildIssuePrompt(issue: IssueView, link?: string): string {
  const section = (title: string, text: string) => (text.trim() ? `## ${title}\n${text.trim()}` : '');
  const facts = [
    `Type: ${issue.kind}`,
    `Priority: ${issue.priority}`,
    issue.due && `Due: ${issue.due}`,
    issue.labels.length > 0 && `Labels: ${issue.labels.join(', ')}`,
    link?.trim() && `Project: ${link.trim()}`,
  ].filter(Boolean);
  return [
    `# ${issue.title}`,
    facts.join('\n'),
    section('Description', issue.summary),
    section('Who it affects', issue.impact),
    section('Steps to reproduce', issue.repro),
    section('Done when', issue.resolution_criteria),
    `## What to do\n${ASK[issue.kind] ?? ASK.Task}${
      issue.resolution_criteria.trim() ? ' Check the result against every point under "Done when".' : ''
    }`,
  ].filter(Boolean).join('\n\n');
}
