# Hyperfeed Issues

## Overview

Hyperfeed Issues is a private issue tracker for any team. An issue is one piece of work: a task, a bug or a request. Only its `title` is required. It can also have:

- `summary`: the description.
- `resolutionCriteria`: what has to be true for it to count as done.
- `impact` and `repro`: for a bug, who it affects and the steps that reproduce it.
- `assignee`, `due`, `labels` and a comment thread.

An empty string means the part is not filled in.

- Kinds: `Task`, `Bug`, `Request`.
- Statuses, in board column order: `Open`, `In progress`, `Blocked`, `Done`. New issues start `Open`.
- Priorities: `low`, `medium`, `high`, `urgent`.
- Issue ids look like `issue-1727000000000-1a2b3c4d`, comment ids like `comment-1727000000000-5e6f7a8b`; both are assigned by the contract.
- `due` is a day, `YYYY-MM-DD`, or `null`.
- `createdAt` and `editedAt` are unix milliseconds as decimal strings. `createdBy` and a comment's `author` are the writer's account id.

## App model

- A workspace is an organization.
- A project is one instance of this app (package `com.calimero.mero-issue-tracker`) in the workspace's organization; the instance's name is the project's. It holds that project's issues, comments and labels, and its `link`: a repository, a website or a document.
- `init` takes no arguments; a new project has an empty `link` until `setLink`.
- Everyone the organization admits (owner, admins, members, guests) may read and triage every issue. Only a comment's author may edit or delete it, and only an issue's creator may delete it: anyone else gets `Forbidden`.

## Getting started

1. List the account's organizations and pick the workspace, or create one.
2. List the instances of the package in that organization: each one's `name` is a project.
3. If the project you need does not exist, follow "Add a project".
4. Call the methods below on the project's app id. Method and argument names are camelCase; 64-bit integers travel as decimal strings.

To invite a teammate, create an organization invite (a passkey step-up) and hand over the token; they redeem it after signing in.

## Procedures

### Add a project

1. Make sure no instance in the workspace already has that name.
2. Create an instance of the package in the workspace's organization, named after the project, e.g. `Website`.
3. If it has a link, call `setLink` on it (an empty `url` removes it):

   ```json
   {"url": "https://example.com"}
   ```

### List projects

List the package's instances in the organization; call `getProject` with `{}` on each for its link.

### File an issue

Call `createIssue`; it returns the new issue id. Whoever it is assigned to is told, if they connected Hyperfeed:

```json
{"kind": "Task", "title": "Renew the office lease", "summary": "The current one ends in March.", "impact": "", "repro": "", "resolutionCriteria": "The new lease is signed.", "priority": "medium", "labels": ["office"], "assignee": null, "due": "2027-03-01"}
```

For a bug, fill in `impact` and `repro` too.

### Find issues

`listIssues` filters by exact `status`, `assignee` and `label`; `null` (or leaving it out) means no filter.
Results are ordered by creation time, at most the first 1,000.

```json
{"status": "Open", "assignee": null, "label": "ci"}
```

`getIssue` with `{"issueId": "<issue id>"}` returns the issue and its comments.
`getStatusCounts` with `{}` returns the count per column.

### Triage an issue

- Status: `setStatus` with `{"issueId": "<issue id>", "status": "In progress"}`.
- Priority: `setPriority` with `{"issueId": "<issue id>", "priority": "urgent"}`.
- Assignee: `setAssignee` with `{"issueId": "<issue id>", "assignee": "<account id>"}`; `null` clears it. The app suggests workspace members' account ids, but any text is accepted.
- Labels: `addLabel` / `removeLabel` with `{"issueId": "<issue id>", "label": "ci"}`.
- Title, kind and due date: `setTitle` with `title`, `setKind` with `kind`, `setDue` with `due` (`null` clears it).
- Text: `setSummary`, `setImpact`, `setRepro`, `setResolutionCriteria`, each with `issueId` and the new text, e.g. `{"issueId": "<issue id>", "summary": "Fails on every third run."}`; an empty string clears it.

### Discuss an issue

`addComment` with `{"issueId": "<issue id>", "body": "Seen again on main."}` returns the comment id.
The author may `editComment` with `{"commentId": "<comment id>", "newBody": "Seen twice on main."}` or `deleteComment` with `{"commentId": "<comment id>"}`.

### Delete an issue

As its creator, `deleteIssue` with `{"issueId": "<issue id>"}`. Its labels and its whole comment thread go with it.

### Hand an issue to an assistant

Call `getIssue` and `getProject`, then give the assistant the title, kind, priority, due date and the parts that are filled in, each under its own heading. For a bug, ask it to reproduce first.

## Rules and limits

- `title`: 1 to 200 characters; each label: 1 to 64. A comment must not be blank.
- `kind`, `status` and `priority` must be exactly one of the listed values; the status values are case-sensitive and `In progress` has a space.
- `due` must be a day that exists. A project's link must start with `http://` or `https://`.
- Adding a label twice keeps one; removing a missing label succeeds.
- Errors are `{ code, fields }`: `NotFound { id }`, `Invalid { message }`, `Forbidden { message }`.
- An issue belongs to one project: to move it, file it again in the other project and delete the original.
