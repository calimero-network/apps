// ── The route table, as data ─────────────────────────────────────────────────
//
// Exported so the tests can assert properties of the REAL table rather than of a
// parallel copy that drifts. `App.tsx` maps over exactly this.
//
// `/landing` once looped forever on an old deployment (a GitHub Pages 404 shim
// that `routes.test.ts` keeps out), so:
//
//   1. There is ONE route table with ONE catch-all. There used to be two nested
//      `<Routes>`, each with its own `path="*"` — one rendering the connect gate
//      inside the sidebar layout, one rendering the dashboard. Two catch-alls
//      that can each render a screen which navigates is where a client-side
//      cycle would hide.
//   2. **Nothing in this table redirects.** An unknown path renders a terminal
//      "not found" screen with links; it does not bounce. Signed out, `ConnectGate`
//      stands in for the page, and leaves for Hyperfeed's origin at most once.

/** Which screen a path shows. `notFound` renders signed out too. */
export type Screen =
  | 'home'
  | 'workspaces'
  | 'agreements'
  | 'agreement'
  | 'signatures'
  | 'notFound';

export interface RouteDef {
  path: string;
  screen: Screen;
  /**
   * True when a signed-out visitor sees this screen as-is. False means the
   * connect screen stands in — as a RENDER, never a redirect, so the URL the
   * visitor typed survives the login and they land where they meant to.
   */
  publicScreen: boolean;
}

/** Every path the app has; an unknown one shows `notFound`. */
export const ROUTES: readonly RouteDef[] = [
  { path: '/', screen: 'home', publicScreen: false },
  { path: '/workspaces', screen: 'workspaces', publicScreen: false },
  // The agreements inside one workspace. `/agreements` below shows the same
  // screen for whichever workspace is active, so a link to a workspace and the
  // app's own navigation land in the same place.
  {
    path: '/workspaces/:workspaceId',
    screen: 'agreements',
    publicScreen: false,
  },
  { path: '/agreements', screen: 'agreements', publicScreen: false },
  {
    path: '/agreements/:agreementId',
    screen: 'agreement',
    publicScreen: false,
  },
  { path: '/signatures', screen: 'signatures', publicScreen: false },
  { path: '*', screen: 'notFound', publicScreen: true },
];

/** The catch-all, which must exist exactly once. */
export const CATCH_ALL = '*';

/**
 * What a signed-in visitor sees at `/`.
 *
 * Expressed as a RENDER decision in `App.tsx`, not a redirect: a signed-in
 * person at `/` is shown their workspaces without the URL changing underneath
 * them.
 *
 * The workspace picker rather than the agreements list, because an agreement
 * cannot exist outside a workspace: rc.41 binds every context to a group, so
 * "your agreements" with no workspace chosen is a screen whose only button
 * cannot work. See `lib/agreements`.
 *
 * At `/` (not at `/workspaces`) the picker then resumes the workspace open
 * last, when this node still lists it — see `pickResumeWorkspace` — or else
 * settles on `/workspaces`. Either is a single `replace` into a screen that
 * never navigates on its own, so it cannot cycle.
 */
export const HOME_SCREEN_WHEN_SIGNED_IN: Screen = 'workspaces';
