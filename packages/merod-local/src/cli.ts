#!/usr/bin/env node
/**
 * Local development for component apps on core's `merod local`, replacing
 * merobox. Run from the repo root (Node >= 22.18 runs this TypeScript as is):
 *
 *   pnpm dev:local <app>          merod local + build + deploy + the app's Vite dev server
 *   pnpm merod-local up [--fresh] merod local in this terminal (Ctrl-C stops it)
 *   pnpm merod-local deploy <app> build, upload to the running cluster, write the app's
 *                                 .env.development.local, print the frontend URL
 *   pnpm merod-local e2e <app>    the app's scenarios/*.json on the cluster (started
 *                                 fresh when none is running)
 *   pnpm merod-local e2e <app> --cluster staging --package P --version V --wasm FILE
 *                                 the same scenarios on the staging cluster, each app
 *                                 created from P@V as the staging registry serves it
 *                                 (installed by the stored identity, checked to run
 *                                 FILE's wasm); see staging.ts for the environment
 *   pnpm merod-local identity --cluster staging --name NAME
 *                                 sign up the stored identity staging e2e runs as and
 *                                 print it (the STAGING_E2E_IDENTITY secret)
 *
 * `--wasm FILE` (deploy, dev, e2e) uses a component built elsewhere (CI's build
 * job) instead of building one. `MEROD_BIN` names the merod binary.
 */

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  LOCAL_NODES,
  PASSKEY_ORIGIN,
  ROOT,
  STATE_DIR,
  appDir,
  buildComponent,
  healthy,
  scenarioFiles,
  signUp,
  startCluster,
  type Started,
} from "./cluster.ts";
import { runScenario, type RunOptions, type Source } from "./e2e.ts";
import { parseIdentity, sha256File, signInIdentity, stagingTarget } from "./staging.ts";
import { signUpOn } from "./cluster.ts";

interface Args {
  command: string | undefined;
  app: string | undefined;
  wasm: string | undefined;
  fresh: boolean;
  cluster: string | undefined;
  package: string | undefined;
  version: string | undefined;
  name: string | undefined;
}

function parse(argv: string[]): Args {
  const args: Args = {
    command: argv[0],
    app: undefined,
    wasm: undefined,
    fresh: false,
    cluster: undefined,
    package: undefined,
    version: undefined,
    name: undefined,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fresh") args.fresh = true;
    else if (a === "--wasm") args.wasm = argv[++i];
    else if (a === "--cluster") args.cluster = argv[++i];
    else if (a === "--package") args.package = argv[++i];
    else if (a === "--version") args.version = argv[++i];
    else if (a === "--name") args.name = argv[++i];
    else if (a?.startsWith("--")) throw new Error(`unknown flag ${a}`);
    else args.app = a;
  }
  if (args.cluster !== undefined && args.cluster !== "staging") {
    throw new Error(`--cluster takes only staging, not ${args.cluster}`);
  }
  return args;
}

function need(app: string | undefined): string {
  if (!app) throw new Error("name the app: e.g. kv-store");
  appDir(app);
  return app;
}

/** Uploads the app's component as a fresh deployer account; returns the bundle hash. */
async function upload(app: string, wasm: string | undefined): Promise<string> {
  const path = wasm ?? buildComponent(app);
  const deployer = await signUp(`deployer-${Date.now().toString(36)}`, LOCAL_NODES[0] as string);
  const bundle = (
    await deployer.client.packages.bundlePut({
      body: new Uint8Array(readFileSync(path)),
      contentType: "application/wasm",
    })
  ).hash;
  console.log(`• uploaded ${relative(ROOT, path)} as bundle ${bundle}`);
  return bundle;
}

/**
 * `apps/<app>/app/.env.development.local` (gitignored: `*.local`), which Vite's
 * dev server reads: the local nodes and the bundle a signed-in person creates
 * their own instance from. A raw bundle no package ships is visible to every
 * account on the cluster, so the deployer and the person need not be the same.
 */
function writeEnv(app: string, bundle: string): string {
  const path = join(appDir(app), "app", ".env.development.local");
  writeFileSync(
    path,
    [
      "# Written by `pnpm dev:local` / `pnpm merod-local deploy`; regenerated on every deploy.",
      "VITE_CALIMERO_TARGET=local",
      `VITE_CALIMERO_NODES=${LOCAL_NODES.join(",")}`,
      `VITE_CALIMERO_BUNDLE=${bundle}`,
      "",
    ].join("\n"),
  );
  return path;
}

async function deploy(app: string, wasm: string | undefined): Promise<void> {
  if (!(await healthy(LOCAL_NODES[0] as string))) {
    throw new Error("no cluster at 127.0.0.1:2501: run `pnpm merod-local up` first, or `pnpm dev:local <app>`");
  }
  const bundle = await upload(app, wasm);
  const env = writeEnv(app, bundle);
  console.log(`• wrote ${relative(ROOT, env)}`);
  console.log(`\n  ${app}: start its dev server (pnpm --filter ./apps/${app}/app dev) and open ${PASSKEY_ORIGIN}/\n`);
}

async function dev(app: string, wasm: string | undefined, fresh: boolean): Promise<void> {
  let cluster: Started | undefined;
  if (await healthy(LOCAL_NODES[0] as string)) {
    console.log("• using the merod local already running on 127.0.0.1:2501");
  } else {
    const log = join(STATE_DIR, "merod.log");
    console.log(`• starting merod local (log: ${relative(ROOT, log)})`);
    cluster = await startCluster({ fresh, log });
  }
  const bundle = await upload(app, wasm);
  writeEnv(app, bundle);
  // Port 5173 exactly: it is the origin merod local trusts passkey ceremonies from.
  const vite = spawn("pnpm", ["--filter", `./apps/${app}/app`, "dev", "--port", "5173", "--strictPort"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  console.log(`\n  ${app} on merod local: ${PASSKEY_ORIGIN}/  (Ctrl-C stops both)\n`);
  const stop = () => {
    vite.kill("SIGINT");
    cluster?.stop();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise<void>((done) => vite.on("exit", () => done()));
  cluster?.stop();
}

/** Runs every scenario file; throws when one failed. */
async function runAll(files: string[], source: Source, options: RunOptions = {}): Promise<void> {
  let failed = 0;
  for (const file of files) {
    const name = relative(ROOT, file);
    const started = Date.now();
    try {
      const result = await runScenario(file, source, options);
      const took = `${((Date.now() - started) / 1000).toFixed(1)}s`;
      if (result.status === "skipped") console.log(`SKIP ${name}: ${result.reason}`);
      else console.log(`PASS ${name} (${took})`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed > 0) throw new Error(`${failed} of ${files.length} scenarios failed`);
}

/** The scenarios on the staging cluster, each app from `pkg@version` as the staging registry serves it. */
async function e2eStaging(app: string, args: Args): Promise<void> {
  const files = scenarioFiles(app);
  if (files.length === 0) throw new Error(`apps/${app}/logic/scenarios has no scenario`);
  if (!args.package || !args.version || !args.wasm) {
    throw new Error("--cluster staging needs --package, --version and --wasm (the wasm packed in the staged .mpk)");
  }
  const identity = parseIdentity(process.env.CALIMERO_E2E_IDENTITY);
  const target = await stagingTarget();
  console.log(`• ${target.name}: ${target.nodes.join(", ")}; owner ${identity.accountId}`);
  await runAll(
    files,
    { package: args.package, version: args.version, wasmHash: sha256File(args.wasm) },
    { target, owner: () => signInIdentity(target, identity, target.nodes[0] as string), cleanUp: true },
  );
}

/**
 * Signs up a staging account with a counter-less software passkey and prints
 * it as STAGING_E2E_IDENTITY wants it. Done once, by a person: the account then
 * needs a deployer grant on the staging cluster before e2e can run as it.
 */
async function identity(args: Args): Promise<void> {
  if (args.cluster !== "staging") throw new Error("identity needs --cluster staging");
  if (!args.name) throw new Error("identity needs --name (the account's name)");
  const target = await stagingTarget();
  const person = await signUpOn(target, args.name, target.nodes[0] as string, true);
  console.log(JSON.stringify({ accountId: person.accountId, credential: await person.passkey.toBrowser() }));
}

async function e2e(app: string, wasm: string | undefined): Promise<void> {
  const files = scenarioFiles(app);
  if (files.length === 0) throw new Error(`apps/${app}/logic/scenarios has no scenario`);
  let cluster: Started | undefined;
  if (!(await healthy(LOCAL_NODES[0] as string))) {
    const log = join(STATE_DIR, "merod.log");
    console.log(`• starting a fresh merod local (log: ${relative(ROOT, log)})`);
    cluster = await startCluster({ fresh: true, log });
  }
  try {
    const bundle = await upload(app, wasm);
    await runAll(files, { bundle });
  } finally {
    cluster?.stop();
  }
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  switch (args.command) {
    case "up": {
      const cluster = await startCluster({ fresh: args.fresh });
      console.log(`• merod local is up: ${LOCAL_NODES.join(", ")} (Ctrl-C stops it)`);
      process.on("SIGINT", () => cluster.stop());
      await new Promise<void>((done) => cluster.child.on("exit", () => done()));
      return;
    }
    case "deploy":
      return deploy(need(args.app), args.wasm);
    case "dev":
      return dev(need(args.app), args.wasm, args.fresh);
    case "e2e":
      return args.cluster === "staging" ? e2eStaging(need(args.app), args) : e2e(need(args.app), args.wasm);
    case "identity":
      return identity(args);
    default:
      console.log(
        "usage: merod-local {up [--fresh] | deploy <app> | dev <app> [--fresh] | e2e <app> [--cluster staging --package P --version V] | identity --cluster staging --name NAME} [--wasm FILE]",
      );
      process.exitCode = args.command ? 2 : 0;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
