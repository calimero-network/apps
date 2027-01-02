import { describe, expect, it, vi } from 'vitest';
import type { CalimeroClient } from '@calimero-network/mero-js';
import {
  VaultSession,
  fingerprintOf,
  generateDeviceKey,
} from '@calimero-network/mero-pass';

import {
  MEMBER_DEFAULTS,
  PERSONAL,
  finishPersonalVault,
  finishTeam,
  createVault,
  findVaultByContext,
  listTeamMembers,
  listTeams,
  listVaults,
  inviteTeams,
  joinedTeam,
  migrateDevice,
  vaultAudience,
} from './vaults';
import type { Conn } from './vaults';
import { withRoutes } from '@calimero-apps/connect/testing';

/** A fake `CalimeroClient` over one org with an open and an invite-only vault. */
function fakeClient(overrides: Record<string, unknown> = {}) {
  const orgs: Record<string, Record<string, unknown>> = {
    org1: {
      name: 'Acme',
      members: { me: 'owner', bob: 'member', gus: 'guest' },
      memberMetadata: { bob: { name: 'Bob' } },
      metadata: null,
      defaultCapabilities: MEMBER_DEFAULTS,
      capabilities: {},
      teams: {
        t1: {
          teamId: 't1',
          name: 'Prod',
          join: 'invite',
          members: { bob: true },
        },
      },
    },
    org2: {
      name: 'Private',
      members: { me: 'owner' },
      metadata: PERSONAL,
      teams: {},
    },
  };
  const apps = [
    {
      appId: 'open1',
      name: 'Shared',
      owner: 'me',
      org: 'org1',
      bundle: 'b',
      package: null,
      version: null,
    },
    {
      appId: 'prod1',
      name: 'Prod keys',
      owner: 'me',
      org: 'org1',
      bundle: 'b',
      package: null,
      version: null,
    },
    {
      appId: 'mine1',
      name: 'Private',
      owner: 'me',
      org: 'org2',
      bundle: 'b',
      package: null,
      version: null,
    },
  ];
  const client = withRoutes({
    me: vi.fn(async () => ({
      accountId: 'me',
      name: 'Me',
      orgs: [
        { orgId: 'org1', name: 'Acme', role: 'owner' },
        { orgId: 'org2', name: 'Private', role: 'owner' },
      ],
    })),
    getOrg: vi.fn(
      async (org: string) =>
        orgs[org] ?? { name: 'New', members: { me: 'owner' } },
    ),
    listApps: vi.fn(async () => apps),
    getApp: vi.fn(async (id: string) => ({
      grants: id === 'prod1' ? [{ kind: 'team', team: 't1' }] : [{ kind: 'org' }],
    })),
    createOrg: vi.fn(async () => 'org9'),
    setCapabilities: vi.fn(async () => {}),
    setOrgMetadata: vi.fn(async () => {}),
    setMemberMetadata: vi.fn(async () => {}),
    createTeam: vi.fn(async () => 'team9'),
    createApp: vi.fn(async () => 'app9'),
    call: vi.fn(async () => ({ index: 1, result: null, events: [] })),
    invite: vi.fn(async () => 'token'),
    redeemInvite: vi.fn(async () => ({ org: 'org1' })),
    ...overrides,
  });
  return client as typeof client & CalimeroClient;
}

const passkey = () => ({}) as never;

/** An org as the node's consent page makes it, then what the app does after. */
async function createTeam(conn: Conn, name: string) {
  const { orgId } = await conn.client.orgs.create({ name });
  return finishTeam(conn, orgId, 'me', 'Me');
}

async function createPersonalVault(conn: Conn) {
  const { orgId } = await conn.client.orgs.create({ name: 'Private' });
  return finishPersonalVault(conn, orgId, 'Private');
}

describe('teams and vaults on orgs and app instances', () => {
  it('lists each org as a team, with its vaults, members and the personal marker', async () => {
    const client = fakeClient();
    expect(await listTeams({ client, source: 'b' })).toEqual([
      {
        namespaceId: 'org1',
        name: 'Acme',
        role: 'owner',
        memberCount: 3,
        vaultCount: 2,
        personal: false,
      },
      {
        namespaceId: 'org2',
        name: 'Private',
        role: 'owner',
        memberCount: 1,
        vaultCount: 1,
        personal: true,
      },
    ]);
    expect(client.listApps).toHaveBeenCalledWith({ bundle: 'b' });
    await listTeams({ client, source: { package: 'com.calimero.mero-pass' } });
    expect(client.listApps).toHaveBeenLastCalledWith({
      package: 'com.calimero.mero-pass',
    });
  });

  it('leaves out an org made for another app, and keeps a team made here before it holds a vault', async () => {
    const meta: Record<string, unknown> = {};
    const base = fakeClient();
    const client = fakeClient(withRoutes({
      me: vi.fn(async () => ({
        orgs: [
          { orgId: 'org1', name: 'Acme', role: 'owner' },
          { orgId: 'ow', name: 'overworld', role: 'owner' },
          { orgId: 'org9', name: 'Fresh', role: 'owner' },
        ],
      })),
      listApps: vi.fn(async (f?: { bundle?: string }) => {
        const all = [
          ...(await base.listApps()),
          { appId: 'w1', name: 'overworld', owner: 'me', org: 'ow', bundle: 'blocks', package: 'com.calimero.mero-blocks', version: null },
        ];
        return all.filter((a) => !f?.bundle || a.bundle === f.bundle);
      }),
      getOrg: vi.fn(async (org: string) => ({ ...(await base.getOrg(org)), metadata: meta[org] ?? null })),
      setOrgMetadata: vi.fn(async (org: string, m: unknown) => {
        meta[org] = m;
      }),
    }) as never);
    expect((await listTeams({ client, source: 'b' })).map((t) => t.namespaceId)).toEqual(['org1']);
    await createTeam({ client, source: 'b', passkey }, 'Fresh');
    expect((await listTeams({ client, source: 'b' })).map((t) => t.namespaceId)).toEqual(['org1', 'org9']);
  });

  it('lists an org’s vaults, the invite-only one with its team', async () => {
    const vaults = await listVaults(
      { client: fakeClient(), source: 'b' },
      'org1',
    );
    expect(vaults).toEqual([
      {
        vaultId: 'prod1',
        name: 'Prod keys',
        contextId: 'prod1',
        memberCount: 2,
        joined: true,
        restricted: true,
        team: 't1',
      },
      {
        vaultId: 'open1',
        name: 'Shared',
        contextId: 'open1',
        memberCount: 3,
        joined: true,
        restricted: false,
        team: null,
      },
    ]);
  });

  it('creates a team whose members may add vaults and invite', async () => {
    const client = fakeClient();
    const made = await createTeam({ client, source: 'b', passkey }, 'New');
    expect(made).toEqual({ namespaceId: 'org9', warning: null });
    expect(client.setCapabilities).toHaveBeenCalledWith(
      'org9',
      MEMBER_DEFAULTS,
      expect.objectContaining({ confirm: expect.any(Function) }),
    );
    expect(client.setMemberMetadata).toHaveBeenCalledWith('org9', 'me', {
      name: 'Me',
    });
  });

  it('keeps the team when the member defaults are refused, and says so', async () => {
    const client = fakeClient({
      setCapabilities: vi.fn(async () => {
        throw new Error('cancelled');
      }),
    });
    const made = await createTeam({ client, source: 'b', passkey }, 'New');
    expect(made.namespaceId).toBe('org9');
    expect(made.warning).toMatch(/passkey/);
  });

  it('creates an open vault, and an invite-only one behind its own team, naming each', async () => {
    const client = fakeClient();
    await createVault(
      { client, source: 'b', passkey },
      { namespaceId: 'org1', name: 'Ops', restricted: false },
    );
    expect(client.createApp).toHaveBeenLastCalledWith('Ops', 'b', {
      org: 'org1',
    });
    expect(client.call).toHaveBeenLastCalledWith('app9', 'renameVault', {
      name: 'Ops',
    });

    await createVault(
      { client, source: 'b', passkey },
      { namespaceId: 'org1', name: 'Prod', restricted: true },
    );
    expect(client.createTeam).toHaveBeenCalledWith('org1', 'Prod', 'invite');
    expect(client.createApp).toHaveBeenLastCalledWith('Prod', 'b', {
      org: 'org1',
      grants: [{ kind: 'team', team: 'team9' }],
    });
  });

  it('creates a private vault in an org marked personal', async () => {
    const client = fakeClient();
    expect(await createPersonalVault({ client, source: 'b', passkey })).toEqual(
      {
        contextId: 'app9',
        namespaceId: 'org9',
      },
    );
    expect(client.setOrgMetadata).toHaveBeenCalledWith('org9', PERSONAL);
  });

  it('finds a vault’s team and kind from its instance id', async () => {
    const client = fakeClient();
    expect(await findVaultByContext({ client, source: 'b' }, 'prod1')).toEqual({
      namespaceId: 'org1',
      vaultId: 'prod1',
      name: 'Prod keys',
      restricted: true,
      team: 't1',
      personal: false,
    });
    expect(
      (await findVaultByContext({ client, source: 'b' }, 'mine1'))?.personal,
    ).toBe(true);
    expect(
      await findVaultByContext({ client, source: 'b' }, 'nope'),
    ).toBeNull();
  });

  it('entitles the org to an open vault and only the team (and creator) to an invite-only one', async () => {
    const client = fakeClient();
    expect(
      await vaultAudience(
        { client, source: 'b' },
        { namespaceId: 'org1', vaultId: 'open1' },
      ),
    ).toEqual(new Set(['me', 'bob', 'gus']));
    expect(
      await vaultAudience(
        { client, source: 'b' },
        { namespaceId: 'org1', vaultId: 'prod1' },
      ),
    ).toEqual(new Set(['bob', 'me']));
    const failing = fakeClient({
      getOrg: vi.fn(async () => Promise.reject(new Error('down'))),
    });
    expect(
      await vaultAudience(
        { client: failing, source: 'b' },
        { namespaceId: 'org1', vaultId: 'open1' },
      ),
    ).toBeNull();
  });

  it('invites to an invite-only vault through its team', async () => {
    const client = fakeClient();
    const conn = { client, source: 'b' as const };
    expect((await inviteTeams(conn, 'org1', 't1')).teams).toEqual(['t1']);
    expect((await inviteTeams(conn, 'org1')).teams).toEqual([]);
  });

  it('publishes the joiner’s name in the team it joined', async () => {
    const client = fakeClient();
    await joinedTeam({ client }, 'org1');
    expect(client.setMemberMetadata).toHaveBeenCalledWith('org1', 'me', { name: 'Me' });
  });

  it('lists the team’s people by name, owners and admins as Admin', async () => {
    const people = await listTeamMembers(
      { client: fakeClient() },
      'org1',
      'me',
    );
    expect(
      people.map((p) => [p.accountId, p.name, p.role, p.rawRole, p.isSelf]),
    ).toEqual([
      ['bob', 'Bob', 'member', 'member', false],
      ['gus', '', 'member', 'guest', false],
      ['me', '', 'admin', 'owner', true],
    ]);
  });
});

describe('moving a browser to a new key', () => {
  async function pair() {
    const device = await generateDeviceKey();
    return { device, fingerprint: await fingerprintOf(device.publicRaw) };
  }

  /** Every vault opens; `refuses` is the one that does not take the new key. */
  function sessions(refuses = -1) {
    const order: string[] = [];
    let given = 0;
    vi.spyOn(VaultSession.prototype, 'open').mockResolvedValue('ready');
    vi.spyOn(VaultSession.prototype, 'handOver').mockImplementation(async () => {
      if (given === refuses) throw new Error('an Admin has to open it first');
      order.push('give');
      given += 1;
      return 2;
    });
    vi.spyOn(VaultSession.prototype, 'retire').mockImplementation(async () => {
      order.push('retire');
    });
    return order;
  }

  it('gives every vault’s keys to the new one before the old one goes', async () => {
    const order = sessions();
    const conn = { client: fakeClient(), source: 'b' } as never;
    expect(await migrateDevice(conn, await pair(), await pair(), 'pin')).toBe(6);
    expect(order).toEqual([...Array(3).fill('give'), ...Array(3).fill('retire')]);
  });

  it('keeps the old key everywhere when one vault refuses the new one', async () => {
    const order = sessions(1);
    const conn = { client: fakeClient(), source: 'b' } as never;
    await expect(
      migrateDevice(conn, await pair(), await pair(), 'pin'),
    ).rejects.toThrow('an Admin has to open it first');
    expect(order).toEqual(['give']);
  });
});
