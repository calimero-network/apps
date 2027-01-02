import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { VaultSession } from '@calimero-network/mero-pass';

// What a browser remembers of a recovery key, and making one across vaults of
// which some refuse. The walk over the vaults is stubbed.

const vaults = vi.hoisted(() => ({
  sessions: [] as { name: string; adopt: () => Promise<number> }[],
}));

vi.mock('./vaults', () => ({
  forEachJoinedVault: vi.fn(),
  forEachOpenVault: async (
    _conn: unknown,
    _as: unknown,
    _label: string,
    fn: (s: VaultSession, v: { name: string }) => Promise<number>,
  ) => {
    let n = 0;
    for (const s of vaults.sessions)
      n += await fn({ adoptRecoveryKey: s.adopt } as never, { name: s.name });
    return n;
  },
}));

const {
  createRecoveryKey,
  forgetRecoveryKeys,
  rememberRecoveryKey,
  rememberedRecoveryKey,
  setUpRecoveryKey,
} = await import('./recoveryKey');

describe('a remembered recovery key', () => {
  beforeEach(() => {
    forgetRecoveryKeys();
    localStorage.clear();
  });

  it('is the account’s that made it, and nobody else’s', async () => {
    const key = await createRecoveryKey();
    rememberRecoveryKey('alice', key);
    expect(rememberedRecoveryKey('alice')?.fingerprint).toBe(key.fingerprint);
    expect(rememberedRecoveryKey('bob')).toBeNull();
    expect(rememberedRecoveryKey(null)).toBeNull();
  });

  it('stays per account in a browser that stores nothing', async () => {
    const write = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('private window');
      });
    const key = await createRecoveryKey();
    rememberRecoveryKey('alice', key);
    write.mockRestore();
    expect(rememberedRecoveryKey('alice')?.fingerprint).toBe(key.fingerprint);
    expect(rememberedRecoveryKey('bob')).toBeNull();
  });

  it('is forgotten for everyone when the browser starts over', async () => {
    localStorage.setItem('mero-pass:recovery-key', '{}');
    localStorage.setItem('mero-pass:theme', 'dark');
    rememberRecoveryKey('alice', await createRecoveryKey());
    rememberRecoveryKey('bob', await createRecoveryKey());
    forgetRecoveryKeys();
    expect(rememberedRecoveryKey('alice')).toBeNull();
    expect(rememberedRecoveryKey('bob')).toBeNull();
    expect(Object.keys(localStorage)).toEqual(['mero-pass:theme']);
  });

  it('is made even when a vault does not take it, which is named', async () => {
    vaults.sessions = [
      { name: 'Ops', adopt: async () => 1 },
      {
        name: 'Finance',
        adopt: async () => {
          throw new Error('an Admin has to open the vault first');
        },
      },
    ];
    const made = await setUpRecoveryKey(
      {} as never,
      'alice',
      {} as never,
      'laptop',
    );
    expect(made.code).toMatch(/^[0-9A-Z-]{69}$/);
    expect(made).toMatchObject({ vaults: 1, missed: ['Finance'] });
    expect(rememberedRecoveryKey('alice')).not.toBeNull();
  });
});
