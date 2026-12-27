// scripts/deny-list.mjs: the committed list's rules and the signed form.
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { canonical, follows, payload, problems, signList } from '../deny-list.mjs';

// RFC 8785 for what a list holds: sorted keys, no spaces, integers.
assert.equal(canonical({ b: 1, a: [true, null, 'x"y'] }), '{"a":[true,null,"x\\"y"],"b":1}');
assert.throws(() => canonical({ a: 1.5 }));

// The committed list.
const ok = { sequence: 2, entries: [{ package: 'com.calimero.chat', version: '3.1.95', reason: 'e2e failed on staging' }] };
assert.deepEqual(problems(ok), []);
assert.ok(problems({ sequence: 0, entries: [] }).length);
assert.ok(problems({ sequence: 1, entries: [{ package: 'com.calimero.chat', version: '3.1.95' }] }).some(p => p.includes('reason')));
assert.ok(problems({ sequence: 1, entries: [ok.entries[0], ok.entries[0]] }).some(p => p.includes('duplicate')));
assert.ok(problems({ sequence: 1, entries: [], extra: 1 }).some(p => p.includes('unexpected')));

// Signing: a mero-sign key file, verified the way the registry does.
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const jwk = privateKey.export({ format: 'jwk' });
const key = { private_key: jwk.d, public_key: jwk.x, signer_id: 'did:key:z6Mktest' };
const signed = signList(ok, key);
assert.equal(signed.kind, 'calimero.registry.deny-list');
assert.equal(signed.schema, 1);
assert.equal(signed.signerId, key.signer_id);
assert.equal(signed.sequence, 2);
assert.equal(signed.signature.publicKey, key.public_key);
const sig = Buffer.from(signed.signature.signature, 'base64url');
assert.ok(verify(null, payload(signed), publicKey, sig));

// Any change to an entry breaks the signature.
const tampered = { ...signed, entries: [] };
assert.ok(!verify(null, payload(tampered), publicKey, sig));

// A change keeps every entry and raises sequence by exactly one.
const base = { sequence: 1, entries: [] };
assert.deepEqual(follows(base, ok), []);
assert.deepEqual(follows(base, base), []);
assert.ok(follows(base, { sequence: 3, entries: [] }).length);
assert.ok(follows(ok, { sequence: 3, entries: [] }).some(p => p.includes('append-only')));
assert.ok(follows(ok, { sequence: 2, entries: [] }).some(p => p.includes('raise it')));

console.log('deny-list: ok');
