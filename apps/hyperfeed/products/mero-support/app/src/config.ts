/**
 * The app's identity. The package id is the contract crate's
 * `[package.metadata.calimero] package`; a release's version is the registry's.
 */

/** The package production desks are created from. */
export const APP_PACKAGE = 'com.calimero.mero-support';
/** The app's name in stored keys (sessions, selections): the same key the console always used. */
export const APP_NAME = 'mero-support';
/** Where the agent console lives inside the router. */
export const APP_ROUTE = '/app';
/** Where someone signed out goes: Hyperfeed's front door. What Support is, is told at hyperfeed.me/apps/support. */
export const SIGN_IN_ROUTE = '/';
export const PRODUCT_NAME = 'Hyperfeed Support';
export const APP_DESCRIPTION =
  'A confidential help desk for your website: live chat, tickets and a help center your host never reads';
/**
 * The build talks to the devserver (`build:devserver`, apps/hyperfeed/products/mero-support/README.md "Without a
 * cluster"): development accounts instead of passkeys, one desk per devserver repo, no organizations.
 */
export const DEVSERVER = import.meta.env.VITE_SUPPORT_BACKEND === 'devserver';
