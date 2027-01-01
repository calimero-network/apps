// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  approvalFor,
  fingerprintOf,
  generateDeviceKey,
  generateVaultKey,
  isApproval,
  keyIdOf,
  toB64,
  wrapVaultKey,
} from './crypto.js';
import {
  confirmationCode,
  type DeviceRecord,
  type Role,
  type SecretRecord,
  type VaultApi,
  type WrapRecord,
  VaultSession,
  deviceId,
} from './vaultSession.js';

// ── A shared in-memory vault, and one API handle per person ─────────────────
//
// Mirrors the contract's rules closely enough to exercise the session: roles,
// one device row per account and fingerprint, wraps that only land on an
// unrevoked device of a role holder, what a non-admin may wrap, `rotation_due`
// after a revocation, and field-level updates.

class FakeVault {
  name = 'Team vault';
  currentKey = '';
  defaultRole = 'editor';
  roles = new Map<string, Role>();
  devices = new Map<string, DeviceRecord>();
  wraps = new Map<string, WrapRecord & { by: string }>();
  hadKey = new Set<string>();
  rotationDue = false;
  private clock = 0;
  secrets = new Map<string, SecretRecord>();
  history: { id: string; field: string; previous: string }[] = [];

  constructor(creator: string) {
    this.roles.set(creator, 'admin');
  }

  /** A device by who registered it. */
  device(fingerprint: string, account: string): DeviceRecord | undefined {
    return this.devices.get(deviceId({ fingerprint, account }));
  }

  /** The fingerprints given the current key. */
  holding(): string[] {
    return [...this.wraps.values()]
      .filter((w) => w.key_id === this.currentKey)
      .map((w) => w.recipient)
      .sort();
  }

  wrapsTo(d: DeviceRecord) {
    return [...this.wraps].filter(
      ([, w]) => w.recipient === d.fingerprint && w.account === d.account,
    );
  }

  forget(d: DeviceRecord) {
    for (const [slot] of this.wrapsTo(d)) this.wraps.delete(slot);
    this.devices.delete(deviceId(d));
  }

  revoke(d: DeviceRecord) {
    d.revoked = true;
    if (this.wrapsTo(d).length) this.rotationDue = true;
  }

  private state(): FakeVault {
    return this;
  }

  as(account: string): VaultApi {
    // The handle closes over the shared state, not over `this`.
    const v = this.state();
    const role = () => v.roles.get(account) ?? 'pending';
    const mustWrite = () => {
      if (role() !== 'admin' && role() !== 'editor')
        throw new Error('view-only');
    };
    return {
      async vaultInfo() {
        return {
          name: v.name,
          current_key: v.currentKey,
          default_role: v.defaultRole,
          my_account: account,
          my_role: role(),
          rotation_due: v.rotationDue,
        };
      },
      async registerDevice(fingerprint, publicKey, label, kind) {
        const own = v.device(fingerprint, account);
        if (own?.revoked) throw new Error('this device was revoked');
        if (own) return;
        v.devices.set(deviceId({ fingerprint, account }), {
          fingerprint,
          public_key: publicKey,
          label,
          kind,
          account,
          added_at: ++v.clock,
          revoked: false,
        });
      },
      async revokeDevice(fingerprint, owner) {
        const d = v.device(fingerprint, owner);
        if (!d || d.revoked) throw new Error('no such device');
        if (owner !== account && role() !== 'admin')
          throw new Error('owner or admin only');
        if (owner === account && !v.wrapsTo(d).length) v.forget(d);
        else v.revoke(d);
      },
      async retireDevice(fingerprint) {
        const d = v.device(fingerprint, account);
        if (!d || d.revoked) throw new Error('no such device');
        if (v.wrapsTo(d).length) d.revoked = true;
        else v.forget(d);
      },
      async listDevices() {
        return [...v.devices.values()].map((d) => ({ ...d }));
      },
      async listMembers() {
        const out = new Map<string, Role>(v.roles);
        for (const d of v.devices.values()) {
          if (!out.has(d.account)) out.set(d.account, 'pending');
        }
        return [...out].map(([a, r]) => ({
          account: a,
          role: r,
          devices: 0,
          had_key: v.hadKey.has(a),
        }));
      },
      async keyWrapsFor(recipient) {
        const d = v.device(recipient, account);
        return d && !d.revoked ? v.wrapsTo(d).map(([, w]) => w) : [];
      },
      async keyApprovals() {
        return [...v.wraps.values()].filter((w) => w.key_id === v.currentKey);
      },
      async addKeyWraps(wraps) {
        const holds = (r: Role | undefined) =>
          r === 'admin' || r === 'editor' || r === 'viewer';
        if (!holds(role())) throw new Error('only a member with a role');
        const admin = role() === 'admin';
        if (v.rotationDue && !admin) throw new Error('the key is to change');
        let n = 0;
        for (const w of wraps) {
          const d = v.device(w.recipient, w.account);
          if (!d || d.revoked || !holds(v.roles.get(d.account))) continue;
          if (!admin && d.kind === 'agent') continue;
          if (!admin && w.key_id !== v.currentKey && w.account !== account)
            continue;
          const slot = [w.recipient, w.account, w.key_id, account].join(':');
          if (v.wraps.has(slot)) continue;
          v.wraps.set(slot, { ...w, by: account });
          if (d.kind === 'browser') v.hadKey.add(d.account);
          n += 1;
        }
        return n;
      },
      async rotateKey(keyId, from) {
        if (role() !== 'admin') throw new Error('admin only');
        if (from !== v.currentKey) throw new Error('changed just now');
        for (const w of v.wraps.values())
          if (w.key_id === keyId && v.device(w.recipient, w.account)?.revoked)
            throw new Error('a device was revoked meanwhile');
        v.currentKey = keyId;
        v.rotationDue = false;
      },
      async setRole(target, r) {
        if (role() !== 'admin') throw new Error('admin only');
        v.roles.set(target, r);
      },
      async removeMember(target) {
        if (role() !== 'admin') throw new Error('admin only');
        v.roles.set(target, 'removed');
        for (const d of v.devices.values())
          if (d.account === target && !d.revoked) v.revoke(d);
      },
      async listSecrets() {
        return [...v.secrets.values()].map((s) => ({
          ...s,
          fields: { ...s.fields },
        }));
      },
      async addSecret(id, kind, name, tags, fields) {
        mustWrite();
        v.secrets.set(id, {
          id,
          kind,
          name,
          tags,
          fields: { ...fields },
          created_at: 1,
          created_by: account,
          updated_at: 1,
          updated_by: account,
          trashed: false,
          trashed_at: 0,
        });
        return id;
      },
      async updateSecret(id, name, tags, fields, rekey) {
        mustWrite();
        if (rekey && role() !== 'admin') throw new Error('admin only');
        const s = v.secrets.get(id)!;
        const note = (field: string, previous: string) => {
          if (!rekey && previous) v.history.push({ id, field, previous });
        };
        if (name !== null) {
          note('name', s.name);
          s.name = name;
        }
        if (tags !== null) {
          note('tags', s.tags);
          s.tags = tags;
        }
        for (const [f, val] of Object.entries(fields)) {
          note(f, s.fields[f] ?? '');
          if (val === '') delete s.fields[f];
          else s.fields[f] = val;
        }
      },
      async secretHistory(id) {
        return v.history
          .filter((h) => h.id === id)
          .map((h) => ({
            field: h.field,
            previous: h.previous,
            replaced_at: 1,
            replaced_by: '',
          }));
      },
    };
  }
}

async function person(vault: FakeVault, account: string) {
  return browser(vault, account);
}

/** Another browser of an account that may already have one. */
async function browser(vault: FakeVault, account: string) {
  const device = await generateDeviceKey();
  const fp = await fingerprintOf(device.publicRaw);
  return {
    fp,
    session: new VaultSession(vault.as(account), device, fp, 'test'),
  };
}

const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const CAROL = 'd'.repeat(64);

describe('VaultSession', () => {
  it('bootstraps a key for a new vault and seals everything it writes', async () => {
    const vault = new FakeVault(ALICE);
    const { session } = await person(vault, ALICE);
    expect(await session.open()).toBe('ready');
    expect(vault.currentKey).toMatch(/^[0-9a-f]{64}$/);

    const id = await session.add({
      kind: 'login',
      name: 'GitHub',
      tags: ['dev'],
      fields: { username: 'alice', password: 'hunter2' },
    });
    const stored = vault.secrets.get(id)!;
    const onDisk = JSON.stringify(stored);
    expect(onDisk).not.toContain('GitHub');
    expect(onDisk).not.toContain('hunter2');
    expect(onDisk).not.toContain('dev');
    expect(keyIdOf(stored.fields.password)).toBe(vault.currentKey);

    const [plain] = await session.list();
    expect(plain.name).toBe('GitHub');
    expect(plain.tags).toEqual(['dev']);
    expect(plain.fields.password).toBe('hunter2');
    expect(plain.unreadable).toBe(false);
  });

  it('a newcomer waits until a key holder admits them, then reads', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    await alice.session.add({
      kind: 'login',
      name: 'Bank',
      tags: [],
      fields: { password: 'p' },
    });

    const bob = await person(vault, BOB);
    expect(await bob.session.open()).toBe('waiting');
    const [locked] = await bob.session.list();
    expect(locked.unreadable).toBe(true);

    // Alice opens the vault again: Bob is admitted with the default role and
    // his device gets the key.
    const chores = await alice.session.housekeep();
    expect(chores).toEqual({ admitted: 1, wrapped: 1, removed: 0 });
    expect(vault.roles.get(BOB)).toBe('editor');

    expect(await bob.session.refreshKeys()).toBe('ready');
    const [open] = await bob.session.list();
    expect(open.fields.password).toBe('p');
    expect(bob.session.canWrite).toBe(true);
  });

  it('does not admit an account outside the allowed set', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const bob = await person(vault, BOB);
    await bob.session.open();
    const chores = await alice.session.housekeep(new Set([ALICE]));
    expect(chores).toEqual({ admitted: 0, wrapped: 0, removed: 0 });
    expect(await bob.session.refreshKeys()).toBe('waiting');
  });

  it('sends only the fields that changed', async () => {
    const vault = new FakeVault(ALICE);
    const { session } = await person(vault, ALICE);
    await session.open();
    const id = await session.add({
      kind: 'login',
      name: 'Mail',
      tags: [],
      fields: { username: 'u', password: 'old', url: 'https://mail' },
    });
    const before = (await session.list())[0];
    const urlEnvelope = vault.secrets.get(id)!.fields.url;

    await session.update(before, {
      ...before,
      fields: { ...before.fields, password: 'new' },
    });

    expect(vault.secrets.get(id)!.fields.url).toBe(urlEnvelope);
    const history = await session.history(id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      field: 'password',
      previous: 'old',
      unreadable: false,
    });
  });

  it('rotation locks out a removed member from anything written afterwards', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const bob = await person(vault, BOB);
    await bob.session.open();
    await alice.session.housekeep();
    await bob.session.refreshKeys();
    const oldKey = vault.currentKey;

    // Bob leaves the team. Alice rotates with Bob outside the allowed set.
    vault.roles.delete(BOB);
    await alice.session.add({
      kind: 'login',
      name: 'Before',
      tags: [],
      fields: { password: 'b' },
    });
    const rekeyed = await alice.session.rotate(new Set([ALICE]));
    expect(rekeyed).toBe(1);
    expect(vault.currentKey).not.toBe(oldKey);
    await alice.session.add({
      kind: 'login',
      name: 'After',
      tags: [],
      fields: { password: 'a' },
    });

    // Every stored envelope is now under the new key...
    for (const s of vault.secrets.values()) {
      expect(keyIdOf(s.fields.password)).toBe(vault.currentKey);
    }
    // ...which Bob never received.
    await bob.session.refreshKeys();
    expect(bob.session.state).toBe('waiting');
    const seen = await bob.session.list();
    expect(seen.every((s) => s.unreadable)).toBe(true);

    // Alice still reads everything, and a rekey wrote no history.
    const mine = await alice.session.list();
    expect(mine.map((s) => s.fields.password).sort()).toEqual(['a', 'b']);
    expect(vault.history).toHaveLength(0);
  });

  it('an admin finishes a team-level removal the next time it opens the vault', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const bob = await person(vault, BOB);
    await bob.session.open();
    await alice.session.housekeep(new Set([ALICE, BOB]));
    await bob.session.refreshKeys();
    const oldKey = vault.currentKey;

    // Bob was removed from the team; the node's listing no longer has him.
    const chores = await alice.session.housekeep(new Set([ALICE]));
    expect(chores.removed).toBe(1);
    expect(vault.roles.get(BOB)).toBe('removed');
    expect(vault.currentKey).not.toBe(oldKey);
    await bob.session.refreshKeys();
    expect(bob.session.state).toBe('waiting');
  });

  it('does not remove anyone on a listing that does not include itself', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    vault.roles.set(BOB, 'editor');
    const chores = await alice.session.housekeep(new Set());
    expect(chores.removed).toBe(0);
    expect(vault.roles.get(BOB)).toBe('editor');
  });

  it('hands every key over to a new key pair for the same browser', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    await alice.session.add({
      kind: 'login',
      name: 'Old',
      tags: [],
      fields: { password: 'o' },
    });
    await alice.session.rotate(null);

    const next = await generateDeviceKey();
    const nextFp = await fingerprintOf(next.publicRaw);
    expect(await alice.session.handOver(next, nextFp, 'pin')).toBe(2);

    const after = new VaultSession(vault.as(ALICE), next, nextFp, 'pin');
    expect(await after.open()).toBe('ready');
    expect(after.keyring.size).toBe(2);
    expect((await after.list())[0].fields.password).toBe('o');
  });

  it('a viewer is told it cannot write', async () => {
    const vault = new FakeVault(ALICE);
    vault.defaultRole = 'viewer';
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const bob = await person(vault, BOB);
    await bob.session.open();
    await alice.session.housekeep();
    await bob.session.refreshKeys();
    expect(bob.session.state).toBe('ready');
    expect(bob.session.canWrite).toBe(false);
  });
});

describe('device approval', () => {
  async function aliceWithBob() {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const bob = await person(vault, BOB);
    await bob.session.open();
    await alice.session.housekeep();
    await bob.session.refreshKeys();
    return { vault, alice, bob };
  }

  it('a second browser of an account waits, even when others hold the key', async () => {
    const { alice, bob, vault } = await aliceWithBob();
    const bob2 = await browser(vault, BOB);
    expect(await bob2.session.open()).toBe('waiting');
    expect(await bob2.session.awaitingApproval()).toBe(true);

    // Alice's and Bob's routine chores do not hand it the key.
    expect((await alice.session.housekeep()).wrapped).toBe(0);
    expect((await bob.session.housekeep()).wrapped).toBe(0);
    expect(await bob2.session.refreshKeys()).toBe('waiting');

    // It shows up for Bob's approved browser and for the admin, not for
    // itself.
    const forBob = await bob.session.pendingApprovals();
    expect(forBob.map((d) => d.fingerprint)).toEqual([bob2.fp]);
    expect(await alice.session.pendingApprovals()).toHaveLength(1);
    expect(await bob2.session.pendingApprovals()).toEqual([]);

    expect(await bob.session.approve(forBob[0])).toBe(1);
    expect(await bob2.session.refreshKeys()).toBe('ready');
    expect(await bob.session.pendingApprovals()).toEqual([]);
  });

  it('an editor sees only its own account’s requests', async () => {
    const { alice, bob, vault } = await aliceWithBob();
    await (await browser(vault, ALICE)).session.open();
    expect(await bob.session.pendingApprovals()).toEqual([]);
    expect(await alice.session.pendingApprovals()).toHaveLength(1);
  });

  it('a denied request is withdrawn and never gets a key', async () => {
    const { bob, vault } = await aliceWithBob();
    const bob2 = await browser(vault, BOB);
    await bob2.session.open();
    const [req] = await bob.session.pendingApprovals();
    await bob.session.deny(req);
    expect(vault.device(bob2.fp, BOB)).toBeUndefined();
    expect(await bob.session.pendingApprovals()).toEqual([]);
  });

  it('a browser after a revoked one waits for approval', async () => {
    const { alice, bob, vault } = await aliceWithBob();
    await vault.as(ALICE).revokeDevice(bob.fp, BOB);

    const bob2 = await browser(vault, BOB);
    await bob2.session.open();
    expect(await bob2.session.awaitingApproval()).toBe(true);
    // Alice's chores change the key Bob's old browser had, and let nobody in.
    const before = vault.currentKey;
    await alice.session.refreshKeys();
    expect((await alice.session.housekeep()).wrapped).toBe(0);
    expect(vault.currentKey).not.toBe(before);
    expect(vault.holding()).toEqual([alice.fp]);
    const [request] = await alice.session.pendingApprovals();
    await alice.session.approve(request!);
    expect(await bob2.session.refreshKeys()).toBe('ready');
    await expect(bob.session.open()).rejects.toThrow(/revoked/);
  });

  it('only an account’s earliest browser is let in by itself', async () => {
    const { vault, alice } = await aliceWithBob();
    const first = await browser(vault, CAROL);
    const second = await browser(vault, CAROL);
    await first.session.open();
    await second.session.open();
    expect((await alice.session.housekeep()).wrapped).toBe(1);
    expect(await first.session.refreshKeys()).toBe('ready');
    expect(await second.session.refreshKeys()).toBe('waiting');
    expect(await second.session.awaitingApproval()).toBe(true);
    // The first one lets the second in.
    const [request] = await first.session.pendingApprovals();
    await first.session.approve(request!);
    expect(await second.session.refreshKeys()).toBe('ready');
  });

  // A wrap says a device was let in only when a holder of the key wrote it. A
  // browser without the key can store one for itself, or repeat another's
  // approval, and stays waiting.
  it('a wrap that no key holder approved lets nobody in', async () => {
    const { vault, alice, bob } = await aliceWithBob();
    const bob2 = await browser(vault, BOB);
    await bob2.session.open();
    const device = await generateDeviceKey();
    const other = await generateVaultKey();
    const seen = (await vault.as(BOB).keyApprovals()).find(
      (a) => a.recipient === bob.fp,
    )!;
    for (const [key, approval] of [
      [vault.currentKey, seen.approval],
      [other.keyId, '0'.repeat(64)],
    ] as const)
      await vault.as(BOB).addKeyWraps([
        {
          key_id: key,
          recipient: bob2.fp,
          account: BOB,
          envelope: await wrapVaultKey(other, device.publicRaw),
          approval,
        },
      ]);

    expect(
      (await alice.session.pendingApprovals()).map((d) => d.fingerprint),
    ).toEqual([bob2.fp]);
    await alice.session.rotate(null);
    expect(vault.holding()).toEqual([alice.fp, bob.fp].sort());
    expect(await bob2.session.refreshKeys()).toBe('waiting');
    expect((await alice.session.holders()).browsers).toBe(2);
  });

  it('a device registered with a key that is not its fingerprint’s is skipped', async () => {
    const { vault, alice, bob } = await aliceWithBob();
    const carol = await browser(vault, CAROL);
    await carol.session.open();
    const stranger = await generateDeviceKey();
    vault.device(carol.fp, CAROL)!.public_key = toB64(stranger.publicRaw);
    expect(await alice.session.housekeep()).toMatchObject({ wrapped: 0 });
    vault.device(carol.fp, CAROL)!.public_key = '%';
    await alice.session.rotate(null);
    expect(vault.holding()).toEqual([alice.fp, bob.fp].sort());
    await expect(
      alice.session.approve(vault.device(carol.fp, CAROL)!),
    ).rejects.toThrow(/cannot be used/);
  });

  it('the same browser under two accounts is two devices', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const shared = await generateDeviceKey();
    const fp = await fingerprintOf(shared.publicRaw);
    const as = (who: string) =>
      new VaultSession(vault.as(who), shared, fp, 'test');
    await as(BOB).open();
    await as(CAROL).open();
    await alice.session.housekeep();
    await vault.as(ALICE).removeMember(CAROL);
    await alice.session.refreshKeys();
    await alice.session.housekeep();
    const bob = as(BOB);
    expect(await bob.open()).toBe('ready');
    expect(await bob.refreshKeys()).toBe('ready');
    expect(vault.device(fp, CAROL)?.revoked).toBe(true);
  });

  it('a key change is finished by the next admin to open the vault', async () => {
    const { vault, alice, bob } = await aliceWithBob();
    const id = await alice.session.add({
      kind: 'login',
      name: 'Bank',
      tags: [],
      fields: { password: 'p' },
    });
    const bob2 = await browser(vault, BOB);
    await bob2.session.open();
    await bob.session.approve((await bob.session.pendingApprovals())[0]!);

    // Bob revokes the one he lost. He is no admin, so the key waits for one,
    // and until then he lets nobody in.
    const before = vault.currentKey;
    await vault.as(BOB).revokeDevice(bob2.fp, BOB);
    await bob.session.refreshKeys();
    expect(await bob.session.housekeep()).toMatchObject({ wrapped: 0 });
    expect(vault.currentKey).toBe(before);

    // Alice's browser changes it, and is closed before it has sealed anything.
    const api = vault.as(ALICE);
    const update = api.updateSecret;
    let open = false;
    const flaky = new VaultSession(
      {
        ...api,
        updateSecret: (...args) =>
          open ? update(...args) : Promise.reject(new Error('closed')),
      },
      (alice.session as unknown as { device: never }).device,
      alice.fp,
      'test',
    );
    await flaky.open();
    await expect(flaky.housekeep()).rejects.toThrow('closed');
    expect(vault.currentKey).not.toBe(before);
    expect(keyIdOf(vault.secrets.get(id)!.fields.password!)).toBe(before);

    open = true;
    await flaky.housekeep();
    expect(keyIdOf(vault.secrets.get(id)!.fields.password!)).toBe(
      vault.currentKey,
    );
    expect(vault.holding()).toEqual([alice.fp, bob.fp].sort());
    await bob.session.refreshKeys();
    expect((await bob.session.list())[0]!.fields.password).toBe('p');
  });

  it('an approval that was not stored is an error, not a success', async () => {
    const { vault, bob } = await aliceWithBob();
    const bob2 = await browser(vault, BOB);
    await bob2.session.open();
    const [request] = await bob.session.pendingApprovals();
    await vault.as(ALICE).revokeDevice(bob2.fp, BOB);
    await expect(bob.session.approve(request!)).rejects.toThrow(/not let in/);
  });

  it('rotation reaches approved devices and recovery keys, not requests', async () => {
    const { alice, bob, vault } = await aliceWithBob();
    const rec = await generateDeviceKey();
    const recFp = await fingerprintOf(rec.publicRaw);
    await bob.session.handOver(rec, recFp, 'Recovery key', 'recovery');
    const bob2 = await browser(vault, BOB);
    await bob2.session.open();

    await alice.session.rotate(null);
    expect(vault.holding()).toEqual([alice.fp, bob.fp, recFp].sort());
    expect(await alice.session.holders()).toEqual({
      browsers: 2,
      recovery: 1,
      agents: 0,
    });
  });

  it('a recovery key never needs, or grants, approval', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const rec = await generateDeviceKey();
    const recFp = await fingerprintOf(rec.publicRaw);
    await alice.session.handOver(rec, recFp, 'Recovery key', 'recovery');
    expect(await alice.session.pendingApprovals()).toEqual([]);
    expect(await alice.session.holders()).toEqual({
      browsers: 1,
      recovery: 1,
      agents: 0,
    });

    // Restoring: the recovery pair opens the vault and hands this browser
    // the keys.
    const restorer = new VaultSession(vault.as(ALICE), rec, recFp, 'r');
    expect(await restorer.refreshKeys()).toBe('ready');
    const fresh = await generateDeviceKey();
    const freshFp = await fingerprintOf(fresh.publicRaw);
    expect(await restorer.handOver(fresh, freshFp, 'browser')).toBe(1);
    const after = new VaultSession(vault.as(ALICE), fresh, freshFp, 'b');
    expect(await after.open()).toBe('ready');
  });

  it('a new recovery key replaces the old one, and is not re-given', async () => {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const mk = async () => {
      const k = await generateDeviceKey();
      return {
        publicRaw: k.publicRaw,
        fingerprint: await fingerprintOf(k.publicRaw),
      };
    };
    const first = await mk();
    expect(await alice.session.adoptRecoveryKey(first)).toBe(1);
    expect(await alice.session.adoptRecoveryKey(first)).toBe(0);
    // A different remembered key does not displace it in the background...
    const second = await mk();
    expect(await alice.session.adoptRecoveryKey(second)).toBe(0);
    expect(vault.device(second.fingerprint, ALICE)).toBeUndefined();
    // ...only an explicit replacement does.
    expect(await alice.session.adoptRecoveryKey(second, true)).toBe(1);
    expect(vault.device(first.fingerprint, ALICE)?.revoked).toBe(true);
    expect(vault.device(second.fingerprint, ALICE)?.kind).toBe('recovery');
    // The old code opened the vault, so the key changes; the new one has it.
    await alice.session.refreshKeys();
    await alice.session.housekeep();
    expect(vault.holding()).toEqual([alice.fp, second.fingerprint].sort());
  });

  it('confirmation codes are twelve digits in four groups', () => {
    expect(confirmationCode('0'.repeat(64))).toBe('000 000 000 000');
    expect(confirmationCode('f'.repeat(64))).toBe('474 976 710 655');
    expect(confirmationCode(`0000000f${'0'.repeat(56)}`)).not.toBe(
      confirmationCode(`0000000f0001${'0'.repeat(52)}`),
    );
  });
});

describe('approvals', () => {
  it('check out for exactly the device and key they were written for', async () => {
    const key = await generateVaultKey();
    const d = { account: BOB, kind: 'browser', fingerprint: 'f'.repeat(64) };
    const approval = await approvalFor(key, d);
    expect(approval).toMatch(/^[0-9a-f]{64}$/);
    expect(await isApproval(key, d, approval)).toBe(true);
    for (const other of [
      { ...d, account: ALICE },
      { ...d, kind: 'agent' },
      { ...d, fingerprint: 'e'.repeat(64) },
    ])
      expect(await isApproval(key, other, approval)).toBe(false);
    expect(await isApproval(await generateVaultKey(), d, approval)).toBe(false);
    for (const bad of ['', 'zz', approval.slice(2), approval.toUpperCase()])
      expect(await isApproval(key, d, bad)).toBe(false);
  });
});

describe('an agent', () => {
  const BOT = 'c'.repeat(64);

  async function agent(vault: FakeVault) {
    const device = await generateDeviceKey();
    const fp = await fingerprintOf(device.publicRaw);
    return {
      fp,
      session: new VaultSession(vault.as(BOT), device, fp, 'mero-bot', 'agent'),
    };
  }

  async function vaultWithASecret() {
    const vault = new FakeVault(ALICE);
    const alice = await person(vault, ALICE);
    await alice.session.open();
    const id = await alice.session.add({
      kind: 'api_key',
      name: 'X API',
      tags: [],
      fields: { api_key: 'xk-123' },
    });
    return { vault, alice, id };
  }

  it('is never admitted by housekeeping, and waits for an admin', async () => {
    const { vault, alice } = await vaultWithASecret();
    const bot = await agent(vault);
    expect(await bot.session.open()).toBe('waiting');
    expect(vault.device(bot.fp, BOT)?.kind).toBe('agent');

    await alice.session.housekeep();
    expect(vault.roles.has(BOT)).toBe(false);

    vault.roles.set(BOT, 'viewer');
    await alice.session.housekeep();
    expect(await bot.session.refreshKeys()).toBe('waiting');
    expect(
      (await alice.session.pendingApprovals()).map((d) => d.fingerprint),
    ).toEqual([bot.fp]);
  });

  it('is let in by an admin, not by an editor', async () => {
    const { vault, alice, id } = await vaultWithASecret();
    vault.roles.set(BOB, 'editor');
    const bob = await person(vault, BOB);
    await bob.session.open();
    await alice.session.housekeep();
    expect(await bob.session.refreshKeys()).toBe('ready');

    vault.roles.set(BOT, 'viewer');
    const bot = await agent(vault);
    await bot.session.open();

    await bob.session.housekeep();
    expect(await bob.session.pendingApprovals()).toEqual([]);
    const listed = (await vault.as(BOB).listDevices()).find(
      (d) => d.fingerprint === bot.fp,
    )!;
    await expect(bob.session.approve(listed)).rejects.toThrow(/Admin/);
    expect(await bot.session.refreshKeys()).toBe('waiting');

    const [request] = await alice.session.pendingApprovals();
    await alice.session.approve(request!);
    expect(await bot.session.refreshKeys()).toBe('ready');
    const [secret] = await bot.session.list();
    expect(secret?.id).toBe(id);
    expect(secret?.fields.api_key).toBe('xk-123');
  });

  it('hands nothing on and approves nobody', async () => {
    const { vault, alice } = await vaultWithASecret();
    vault.roles.set(BOT, 'admin');
    const bot = await agent(vault);
    await bot.session.open();
    const [request] = await alice.session.pendingApprovals();
    await alice.session.approve(request!);
    await bot.session.refreshKeys();

    const second = await browser(vault, ALICE);
    await second.session.open();
    expect(await bot.session.pendingApprovals()).toEqual([]);
    expect(await bot.session.housekeep()).toEqual({
      admitted: 0,
      wrapped: 0,
      removed: 0,
    });
    const listed = (await vault.as(BOT).listDevices()).find(
      (d) => d.fingerprint === second.fp,
    )!;
    await expect(bot.session.approve(listed)).rejects.toThrow(/agent/);
    await expect(bot.session.rotate(null)).rejects.toThrow(/Admin/);
  });

  it('is counted apart from the browsers that can bring a vault back', async () => {
    const { vault, alice } = await vaultWithASecret();
    vault.roles.set(BOT, 'viewer');
    const bot = await agent(vault);
    await bot.session.open();
    const [request] = await alice.session.pendingApprovals();
    await alice.session.approve(request!);
    expect(await alice.session.holders()).toEqual({
      browsers: 1,
      recovery: 0,
      agents: 1,
    });
  });
});
