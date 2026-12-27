#!/usr/bin/env node
// Sign the deny-list: the versions that reached the staging registry and were
// never promoted. The registry (app-registry api/lib/deny-list.js) and the
// nodes check it; it is signed by the key that signs the packages it names, so
// a compromised registry cannot strip an entry.
//
//   node scripts/deny-list.mjs check deny-list.json
//       the committed list is well formed (CI; no key)
//   node scripts/deny-list.mjs follows BASE.json deny-list.json
//       a change to the list keeps every entry of BASE and raises sequence by
//       one (CI, against the list on main; the registry enforces the same)
//   node scripts/deny-list.mjs sign deny-list.json KEY.json > signed.json
//       sign it with a mero-sign key file ({private_key, public_key, signer_id})
//
// Signed form: the committed document plus `kind`, `schema` and `signerId`,
// and `signature: {algorithm: "ed25519", publicKey, signature}` over
// SHA-256("calimero.registry.deny-list.v1\0" || RFC 8785 canonical JSON of the
// document without `signature`). The same construction as a bundle manifest,
// under its own domain tag.
//
// No dependencies: Node's crypto signs Ed25519, and the canonical form below
// is RFC 8785 for what a list can hold (objects, arrays, strings, integers).

import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const DOMAIN = Buffer.from('calimero.registry.deny-list.v1\0', 'utf8');
const PKG_RE = /^[a-z0-9][a-z0-9.-]*$/;
const VER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** RFC 8785 for objects, arrays, strings, safe integers, booleans and null. */
export function canonical(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error(`not an integer: ${value}`);
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    // UTF-16 code unit order, which is JavaScript's default sort.
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  throw new Error(`cannot canonicalize ${typeof value}`);
}

export function payload(doc) {
  const unsigned = { ...doc };
  delete unsigned.signature;
  for (const k of Object.keys(unsigned)) if (k.startsWith('_')) delete unsigned[k];
  return createHash('sha256').update(DOMAIN).update(canonical(unsigned), 'utf8').digest();
}

/** Problems with a committed list; empty when it is well formed. */
export function problems(doc) {
  const out = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['not an object'];
  const allowed = new Set(['sequence', 'entries']);
  for (const k of Object.keys(doc)) if (!allowed.has(k)) out.push(`unexpected key '${k}'`);
  if (!Number.isSafeInteger(doc.sequence) || doc.sequence < 1)
    out.push('sequence must be a positive integer, raised by one in every change');
  if (!Array.isArray(doc.entries)) return [...out, 'entries must be an array'];
  const seen = new Set();
  for (const e of doc.entries) {
    const id = `${e?.package}/${e?.version}`;
    if (!PKG_RE.test(e?.package ?? '')) out.push(`bad package in ${JSON.stringify(e)}`);
    if (!VER_RE.test(e?.version ?? '')) out.push(`bad version in ${JSON.stringify(e)}`);
    if (typeof e?.reason !== 'string' || !e.reason) out.push(`${id}: a reason is required`);
    const extra = Object.keys(e ?? {}).filter(k => !['package', 'version', 'reason'].includes(k));
    if (extra.length) out.push(`${id}: unexpected key(s) ${extra.join(', ')}`);
    if (seen.has(id)) out.push(`duplicate entry ${id}`);
    seen.add(id);
  }
  return out;
}

/** Problems with NEXT as the successor of BASE; empty when it follows. */
export function follows(base, next) {
  if (base.sequence === next.sequence) {
    return JSON.stringify(base.entries) === JSON.stringify(next.entries)
      ? []
      : ['the entries changed but sequence did not: raise it by one'];
  }
  const out = [];
  if (next.sequence !== base.sequence + 1)
    out.push(`sequence must go from ${base.sequence} to ${base.sequence + 1}, not ${next.sequence}`);
  const now = new Set(next.entries.map(e => `${e.package}/${e.version}`));
  for (const e of base.entries) {
    const id = `${e.package}/${e.version}`;
    if (!now.has(id)) out.push(`${id} was removed: the deny-list is append-only`);
  }
  return out;
}

export function signList(doc, key) {
  const priv = Buffer.from(key.private_key, 'base64url');
  const pub = Buffer.from(key.public_key, 'base64url');
  if (priv.length !== 32 || pub.length !== 32) throw new Error('key file: expected 32-byte base64url keys');
  if (typeof key.signer_id !== 'string' || !key.signer_id.startsWith('did:key:'))
    throw new Error('key file: signer_id must be a did:key');
  const privateKey = createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: key.private_key, x: key.public_key },
    format: 'jwk',
  });
  const unsigned = {
    kind: 'calimero.registry.deny-list',
    schema: 1,
    signerId: key.signer_id,
    sequence: doc.sequence,
    entries: doc.entries,
  };
  const signature = sign(null, payload(unsigned), privateKey).toString('base64url');
  return {
    ...unsigned,
    signature: { algorithm: 'ed25519', publicKey: key.public_key, signature },
  };
}

function main([cmd, listPath, keyPath]) {
  if (cmd === 'follows') {
    const base = JSON.parse(readFileSync(listPath, 'utf8'));
    const next = JSON.parse(readFileSync(keyPath, 'utf8'));
    const found = [...problems(next), ...follows(base, next)];
    for (const p of found) console.error(`::error::${keyPath}: ${p}`);
    return found.length ? 1 : 0;
  }
  const doc = JSON.parse(readFileSync(listPath, 'utf8'));
  const found = problems(doc);
  if (found.length) {
    for (const p of found) console.error(`::error::${listPath}: ${p}`);
    return 1;
  }
  if (cmd === 'check') {
    console.error(`${listPath}: sequence ${doc.sequence}, ${doc.entries.length} entr${doc.entries.length === 1 ? 'y' : 'ies'}`);
    return 0;
  }
  if (cmd === 'sign' && keyPath) {
    process.stdout.write(`${JSON.stringify(signList(doc, JSON.parse(readFileSync(keyPath, 'utf8'))), null, 2)}\n`);
    return 0;
  }
  console.error('usage: deny-list.mjs check LIST | follows BASE LIST | sign LIST KEY');
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
