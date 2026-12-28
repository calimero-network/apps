import { LOCAL_NODES } from "../../packages/merod-local/src/cluster.ts";
import { appLabel } from "../../packages/connect/src/appHost.ts";

/**
 * Each app's dev server, on its own origin as each app is on its own host in
 * production. `merod local` trusts passkey ceremonies from all of them (the
 * setup passes `--origins`); every one is `localhost`, the relying party a
 * passkey belongs to, so one person's passkey signs them in to every one.
 */
export const ORIGINS = {
  home: "http://localhost:5173",
  chat: "http://localhost:3000",
  kv: "http://localhost:5174",
  feed: "http://localhost:5175",
  issues: "http://localhost:5176",
  crm: "http://localhost:5177",
  calendar: "http://localhost:5178",
  docs: "http://localhost:5179",
  sheets: "http://localhost:5180",
  design: "http://localhost:5181",
  sign: "http://localhost:5182",
  forms: "http://localhost:5183",
  pass: "http://localhost:5184",
  support: "http://localhost:5185",
} as const;

/**
 * Where each app finds the others' pages (`devOrigins` in `packages/connect`):
 * on a cluster it works that out from its own host, which a dev server has not.
 */
export const APP_ORIGINS = JSON.stringify({
  "com.calimero.chat": ORIGINS.chat,
  "com.calimero.hyperfeed": ORIGINS.feed,
  "com.calimero.mero-issue-tracker": ORIGINS.issues,
  "com.calimero.mero-crm": ORIGINS.crm,
  "com.calimero.mero-calendar": ORIGINS.calendar,
  "com.calimero.mero-drive-docs": ORIGINS.docs,
  "com.calimero.mero-sheets": ORIGINS.sheets,
  "com.calimero.mero-design": ORIGINS.design,
  "com.calimero.mero-sign": ORIGINS.sign,
  "com.calimero.mero-forms": ORIGINS.forms,
  "com.calimero.mero-pass": ORIGINS.pass,
  "com.calimero.mero-support": ORIGINS.support,
});

/**
 * The nodes' own pages (the consent page) under `localhost` rather than
 * `127.0.0.1`: a consent page asks for the passkey with the cluster's rp-id,
 * `localhost`, which a browser refuses on `127.0.0.1`. The setup trusts these
 * too, and the spec opens each consent page here.
 */
export const NODE_PAGES = LOCAL_NODES.map((n) => n.replace("//127.0.0.1:", "//localhost:"));

/**
 * Where node 1 serves `pkg`'s frontend from its bundle, on the package's own
 * origin as Calimero Cloud does: a session opened there is bound to `pkg`.
 */
export function servedOrigin(pkg: string): string {
  return `http://${appLabel(pkg)}.${new URL(NODE_PAGES[0]!).host}`;
}
