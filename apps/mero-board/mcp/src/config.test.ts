import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PACKAGE, LOCAL_NODES, loadConfig } from './config.ts';

const BASE = { BOARD_WORKSPACE: 'my-team', CALIMERO_API_KEY: 'key' };

test('loadConfig defaults to the three merod local nodes and the package', () => {
  const cfg = loadConfig(BASE);
  assert.deepEqual(cfg.target, { kind: 'local', nodes: LOCAL_NODES });
  assert.equal(cfg.workspaceRaw, 'my-team');
  assert.equal(cfg.apiKey, 'key');
  assert.deepEqual(cfg.source, { package: DEFAULT_PACKAGE });
  assert.equal(DEFAULT_PACKAGE, 'com.calimero.mero-board');
  assert.equal(cfg.appRaw, undefined);
  assert.equal(cfg.folderDefault, undefined);
});

test('loadConfig reads local nodes (trailing slash trimmed), a dev bundle, a default folder and an app pin', () => {
  const cfg = loadConfig({
    ...BASE,
    CALIMERO_NODES: 'http://127.0.0.1:2601/, http://127.0.0.1:2602',
    BOARD_BUNDLE: 'bundle-hash',
    BOARD_FOLDER: 'marketing',
    BOARD_APP: 'app-1',
  });
  assert.deepEqual(cfg.target, { kind: 'local', nodes: ['http://127.0.0.1:2601', 'http://127.0.0.1:2602'] });
  assert.equal(cfg.source, 'bundle-hash');
  assert.equal(cfg.folderDefault, 'marketing');
  assert.equal(cfg.appRaw, 'app-1');
});

test('loadConfig reads BOARD_PACKAGE, defaulting to this app', () => {
  assert.deepEqual(loadConfig({ ...BASE, BOARD_PACKAGE: 'com.example.board' }).source, { package: 'com.example.board' });
  assert.deepEqual(loadConfig({ ...BASE, BOARD_PACKAGE: '  ' }).source, { package: DEFAULT_PACKAGE });
});

test('loadConfig connects to a cloud cluster by name, with a release floor', () => {
  const cfg = loadConfig({
    ...BASE,
    CALIMERO_TARGET: 'cloud',
    CALIMERO_CLUSTER: 'eu-shared-1',
    CALIMERO_MIN_RELEASE: '2.3.109',
    CALIMERO_ZONE: 'europe-west4-a',
  });
  assert.deepEqual(cfg.target, {
    kind: 'cloud',
    cluster: 'eu-shared-1',
    minReleaseVersion: '2.3.109',
    zone: 'europe-west4-a',
  });
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_TARGET: 'cloud', CALIMERO_MIN_RELEASE: '1' }), /CALIMERO_CLUSTER/);
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_TARGET: 'cloud', CALIMERO_CLUSTER: 'c' }), /CALIMERO_MIN_RELEASE/);
});

test('loadConfig reaches an attested node by URL, with a release floor', () => {
  const cfg = loadConfig({
    ...BASE,
    CALIMERO_TARGET: 'node',
    CALIMERO_NODES: 'https://node.example/',
    CALIMERO_MIN_RELEASE: '2.3.109',
  });
  assert.deepEqual(cfg.target, { kind: 'node', nodes: ['https://node.example'], minReleaseVersion: '2.3.109' });
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_TARGET: 'node', CALIMERO_MIN_RELEASE: '1' }), /CALIMERO_NODES/);
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_TARGET: 'node', CALIMERO_NODES: 'https://n' }), /CALIMERO_MIN_RELEASE/);
});

test('loadConfig throws when neither BOARD_WORKSPACE nor BOARD_APP is set (blank counts as unset)', () => {
  assert.throws(() => loadConfig({ CALIMERO_API_KEY: 'key' }), /BOARD_WORKSPACE|BOARD_APP/);
  assert.throws(() => loadConfig({ CALIMERO_API_KEY: 'key', BOARD_APP: '   ' }), /BOARD_WORKSPACE|BOARD_APP/);
});

test('loadConfig accepts BOARD_APP alone, or both BOARD_APP and BOARD_WORKSPACE', () => {
  const pinned = loadConfig({ CALIMERO_API_KEY: 'key', BOARD_APP: 'app-1' });
  assert.equal(pinned.appRaw, 'app-1');
  assert.equal(pinned.workspaceRaw, undefined);
  const both = loadConfig({ ...BASE, BOARD_APP: 'app-1' });
  assert.equal(both.appRaw, 'app-1');
  assert.equal(both.workspaceRaw, 'my-team');
});

test('loadConfig refuses a missing API key, an unknown target, or a non-http node', () => {
  assert.throws(() => loadConfig({ BOARD_WORKSPACE: 'w' }), /CALIMERO_API_KEY/);
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_TARGET: 'relay' }), /"local", "cloud" or "node"/);
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_NODES: 'ftp://x' }), /not an http/);
  assert.throws(() => loadConfig({ ...BASE, CALIMERO_NODES: ' , ' }), /names no node/);
});
