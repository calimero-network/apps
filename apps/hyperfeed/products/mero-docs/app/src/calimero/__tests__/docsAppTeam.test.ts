/**
 * Docs' own app team (core#4890), against the shared in-memory cluster
 * (`@calimero-apps/connect/testing`), the way mero-chat's `chatAppTeam.test.ts`
 * pins Chat's: a new workspace gets an open team and its registry goes on it;
 * app teams are not folders; invites name the team; the member list is its
 * people; Remove and Leave in an org that keeps its apps apart keep the person
 * in the org; a legacy org works as before.
 */
import { describe, expect, it } from 'vitest';
import type { PasskeyProvider } from '@calimero-network/mero-js';
import { orgCluster } from '@calimero-apps/connect/testing';

import { OrgAdmin } from '../orgs';
import { foldersOf } from '@/lib/coreFolders';

const PKG = 'com.calimero.mero-drive-docs';
const SOURCE = { package: PKG };
const passkey = {} as PasskeyProvider;

function docs(cluster = orgCluster()) {
  return { cluster, admin: new OrgAdmin(cluster.client, cluster.state.me, () => passkey, SOURCE) };
}

/** An org as the node's consent page makes it, then what Docs does after. */
async function createNamespace({ cluster, admin }: ReturnType<typeof docs>) {
  const { orgId } = await cluster.client.orgs.create({ name: 'Acme' });
  await admin.finishNamespace(orgId);
  return orgId;
}

async function workspace(people: Record<string, string> = {}) {
  const made = docs();
  const { cluster, admin } = made;
  const org = await createNamespace(made);
  Object.assign(cluster.org(org).members, people);
  return { cluster, admin, org };
}

const ids = (rows: { members: Array<{ identity: string }> }) => rows.members.map((m) => m.identity);

describe('a new workspace gets Docs\' own app team', () => {
  it('open (standalone), made with `shared: false`; the registry is on it', async () => {
    const { cluster, admin, org } = await workspace();
    expect(cluster.modeOf(org)).toBe('standalone');
    expect(cluster.callsOf('scopeApps')[0]![2]).toEqual({ apps: [{ package: PKG }], shared: false });
    const { contextId } = await admin.createContext({ groupId: org, name: 'Registry' });
    expect(cluster.state.apps.get(contextId)!.grants).toEqual([{ kind: 'team', team: cluster.teamOf(org, PKG) }]);
  });

  it('the app team is not a folder; folders made after it are', async () => {
    const { admin, org } = await workspace();
    const { groupId } = await admin.createGroupInNamespace(org, { name: 'Eng', parentId: org });
    expect((await admin.listSubgroups(org)).map((g) => g.groupId)).toEqual([groupId]);
    expect(foldersOf(await admin.org(org, true)).map((f) => f.id)).toEqual([groupId]);
  });

  it('a top-level folder goes under Docs\' team, where a session on Docs\' page may make one, and lists at the top', async () => {
    const { cluster, admin, org } = await workspace();
    const { groupId } = await admin.createGroupInNamespace(org, { name: 'Eng', parentId: org });
    const team = cluster.teamOf(org, PKG);
    expect((await admin.org(org, true)).teams[groupId]!.parent).toBe(team);
    expect(foldersOf(await admin.org(org, true)).find((f) => f.id === groupId)!.parent_id).toBeNull();
    const { groupId: sub } = await admin.createGroupInNamespace(org, { name: 'Sub', parentId: groupId });
    expect((await admin.org(org, true)).teams[sub]!.parent).toBe(groupId);
    expect(foldersOf(await admin.org(org, true)).find((f) => f.id === sub)!.parent_id).toBe(groupId);
    expect((await admin.listSubgroups(org)).map((g) => g.groupId)).toEqual([groupId]);
  });

  it('a legacy workspace makes top-level folders at the top, as before', async () => {
    const { cluster, admin } = docs();
    cluster.state.declined.add('scopeApps');
    const org = await createNamespace({ cluster, admin });
    const { groupId } = await admin.createGroupInNamespace(org, { name: 'Eng', parentId: org });
    expect((await admin.org(org, true)).teams[groupId]!.parent ?? null).toBeNull();
  });

  it('a declined team leaves a legacy workspace, whose registry has the organization grant', async () => {
    const { cluster, admin } = docs();
    cluster.state.declined.add('scopeApps');
    const org = await createNamespace({ cluster, admin });
    expect(cluster.modeOf(org)).toBe('legacy');
    const { contextId } = await admin.createContext({ groupId: org, name: 'Registry' });
    expect(cluster.state.apps.get(contextId)!.grants).toEqual([{ kind: 'org' }]);
  });
});

describe('an organization Docs was added to from Hyperfeed', () => {
  /** `Acme` holds Docs' team, made on the node's consent page, and nothing of Docs' yet. */
  async function added() {
    const { cluster, admin } = docs();
    const { orgId } = await cluster.client.orgs.create({ name: 'Acme' });
    await cluster.client.orgs.appTeamsScope({ org: orgId, apps: [{ package: PKG }] });
    return { cluster, admin, orgId };
  }

  it('is a workspace before it holds a registry, and says it is empty', async () => {
    const { admin, orgId } = await added();
    expect(await admin.listNamespaces()).toEqual([
      { namespaceId: orgId, name: 'Acme', role: 'owner', memberCount: 1, empty: true },
    ]);
  });

  it('holds a registry like any other once its owner opens it', async () => {
    const { admin, orgId } = await added();
    const { contextId } = await admin.createContext({ groupId: orgId, name: 'Registry' });
    expect(await admin.listGroupContexts(orgId)).toEqual([{ contextId }]);
    expect((await admin.listNamespaces(true))[0]).not.toHaveProperty('empty');
  });

  it('one that holds only another app is still not listed', async () => {
    const { cluster, admin } = docs();
    const { orgId } = await cluster.client.orgs.create({ name: 'Chat only' });
    await cluster.client.orgs.appTeamsScope({ org: orgId, apps: [{ package: 'com.calimero.chat' }] });
    expect(await admin.listNamespaces()).toEqual([]);
  });
});

describe('invites name Docs\' team', () => {
  it('standalone: the workspace invite names it', async () => {
    const { cluster, admin, org } = await workspace();
    expect(await admin.inviteTarget(org)).toEqual({ org, team: null, teams: [cluster.teamOf(org, PKG)], appOnly: false });
  });

  it('a folder invite names Docs\' team and the folder\'s', async () => {
    const { cluster, admin, org } = await workspace();
    const { groupId } = await admin.createGroupInNamespace(org, { name: 'Eng', parentId: org, visibility: 'restricted' });
    cluster.keepAppsApart(org);
    expect(await admin.inviteTarget(groupId)).toEqual({ org, team: groupId, teams: [cluster.teamOf(org, PKG), groupId], appOnly: true });
  });

  it('a legacy org: the org-wide invite, as before', async () => {
    const { cluster, admin } = docs();
    const org = cluster.addOrg({ mode: 'legacy' });
    expect(await admin.inviteTarget(org)).toEqual({ org, team: null, teams: [], appOnly: false });
  });

  it('refuses an org that keeps its apps apart and has no team for Docs, rather than widening to the org', async () => {
    const { cluster, admin } = docs();
    const org = cluster.addOrg({ mode: 'shared' });
    await expect(admin.inviteTarget(org)).rejects.toThrow(/has not set up/);
  });
});

describe('the workspace\'s people are Docs\'', () => {
  const people = { 'acct-bob': 'member', 'acct-cy': 'member', 'acct-gus': 'guest' };

  it('standalone: every member, not a guest without a row', async () => {
    const { admin, org } = await workspace(people);
    expect(ids(await admin.listGroupMembers(org))).toEqual(['acct-me', 'acct-bob', 'acct-cy']);
    expect((await admin.getGroupInfo(org)).memberCount).toBe(3);
  });

  it('apps kept apart: only the people in Docs', async () => {
    const { cluster, admin, org } = await workspace(people);
    cluster.keepAppsApart(org, { [cluster.teamOf(org, PKG)!]: ['acct-me', 'acct-bob'] });
    expect(ids(await admin.listGroupMembers(org))).toEqual(['acct-me', 'acct-bob']);
  });

  it('a legacy org: every org member, the guest too', async () => {
    const { cluster, admin } = docs();
    const org = cluster.addOrg({ mode: 'legacy', members: people });
    expect(ids(await admin.listGroupMembers(org))).toEqual(['acct-me', 'acct-bob', 'acct-cy', 'acct-gus']);
  });
});

describe('Remove and Leave', () => {
  it('apps kept apart: Remove takes the person out of Docs, never the org', async () => {
    const { cluster, admin, org } = await workspace({ 'acct-bob': 'member' });
    cluster.keepAppsApart(org);
    await admin.removeGroupMembers(org, { members: ['acct-bob'] });
    expect(cluster.callsOf('removeTeamMember')[0]!.slice(0, 3)).toEqual([org, cluster.teamOf(org, PKG), 'acct-bob']);
    expect(cluster.org(org).members['acct-bob']).toBe('member');
  });

  it('standalone: Remove takes the person off Docs\' team, and leaves them in the org', async () => {
    const { cluster, admin, org } = await workspace({ 'acct-bob': 'member' });
    await admin.removeGroupMembers(org, { members: ['acct-bob'] });
    expect(cluster.callsOf('removeTeamMember')[0]!.slice(0, 3)).toEqual([org, cluster.teamOf(org, PKG), 'acct-bob']);
    expect(cluster.org(org).members['acct-bob']).toBe('member');
    expect(ids(await admin.listGroupMembers(org))).not.toContain('acct-bob');
  });

  it('legacy: Remove is out of the organization, as before', async () => {
    const { cluster, admin } = docs();
    const legacy = cluster.addOrg({ mode: 'legacy', members: { 'acct-bob': 'member' } });
    await admin.removeGroupMembers(legacy, { members: ['acct-bob'] });
    expect(cluster.org(legacy).members['acct-bob']).toBeUndefined();
  });

  it('a folder row is removed from the folder only; an app team is refused there', async () => {
    const { cluster, admin, org } = await workspace({ 'acct-bob': 'member' });
    const { groupId } = await admin.createGroupInNamespace(org, { name: 'Eng', parentId: org, visibility: 'restricted' });
    await admin.addGroupMembers(groupId, { members: [{ identity: 'acct-bob' }] });
    await admin.removeGroupMembers(groupId, { members: ['acct-bob'] });
    expect(cluster.org(org).teams[groupId]!.members['acct-bob']).toBeUndefined();
    expect(cluster.org(org).members['acct-bob']).toBe('member');
  });

  it('apps kept apart: Leave is Docs only, and says when it was the last app there', async () => {
    const { cluster, admin, org } = await workspace({ 'acct-ana': 'owner' });
    cluster.keepAppsApart(org);
    cluster.org(org).members['acct-me'] = 'member';
    expect(await admin.leaveNamespace(org)).toEqual({ left: 'app', lastApp: true });
    expect(cluster.org(org).members['acct-me']).toBe('member');
    await admin.leaveOrganization(org);
    expect(cluster.org(org).members['acct-me']).toBeUndefined();
  });

  it('standalone: Leave is Docs\' team, with the organization offered too', async () => {
    const { cluster, admin, org } = await workspace({ 'acct-ana': 'owner' });
    cluster.org(org).members['acct-me'] = 'member';
    expect(await admin.leaveNamespace(org)).toEqual({ left: 'app', lastApp: true });
    expect(cluster.org(org).members['acct-me']).toBe('member');
  });

  it('legacy: Leave is leaving the organization', async () => {
    const { cluster, admin } = docs();
    const legacy = cluster.addOrg({ mode: 'legacy', members: { 'acct-ana': 'owner' } });
    cluster.org(legacy).members[cluster.state.me] = 'member';
    expect(await admin.leaveNamespace(legacy)).toEqual({ left: 'org', lastApp: false });
    expect(cluster.org(legacy).members[cluster.state.me]).toBeUndefined();
  });
});

describe('adding Docs to an organization whose apps have teams', () => {
  it('an admin of an open org: Docs\' team is made open', async () => {
    const { cluster, admin } = docs();
    const org = cluster.addOrg({ mode: 'standalone', role: 'admin' });
    await admin.createContext({ groupId: org, name: 'Registry' });
    expect(cluster.callsOf('scopeApps')[0]![2]).toEqual({ apps: [{ package: PKG }], shared: false });
    expect(cluster.modeOf(org)).toBe('standalone');
  });

  it('an admin of an org that keeps its apps apart: made closed', async () => {
    const { cluster, admin } = docs();
    const org = cluster.addOrg({ mode: 'shared', role: 'admin' });
    await admin.createContext({ groupId: org, name: 'Registry' });
    expect(cluster.callsOf('scopeApps')[0]![2]).toEqual({ apps: [{ package: PKG }], shared: true });
  });

  it('a member is told only owners and admins can add it', async () => {
    const { cluster, admin } = docs();
    const org = cluster.addOrg({ mode: 'standalone', role: 'member' });
    await expect(admin.createContext({ groupId: org, name: 'Registry' })).rejects.toThrow(/owners and admins can add Hyperfeed Docs/);
    expect(cluster.callsOf('createApp')).toEqual([]);
  });
});
