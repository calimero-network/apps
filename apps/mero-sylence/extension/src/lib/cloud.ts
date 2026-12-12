/**
 * Which Calimero Cloud this build signs in to, fixed when it is built by
 * `VITE_CALIMERO_ENV`: `production` (the default) or `staging`, the variable
 * packages/connect reads. The addresses are mero-js's `CLOUD_ENVIRONMENTS` and
 * the App Registry's (checked against them in tests), written out per Cloud so a
 * build carries only its own: Vite replaces the variable with its value and the
 * other Cloud's branch is dropped.
 */
export const STAGING: boolean = import.meta.env.VITE_CALIMERO_ENV === "staging";

/** Where Cloud serves an app's page: `https://{label}.{APPS_DOMAIN}`. */
export const APPS_DOMAIN: string = STAGING ? "apps.relay.staging.cloud.calimero.network" : "apps.calimero.network";

/** Cloud's public directory: which cluster hosts serve a package (`{DIRECTORY}/{package}`). */
export const DIRECTORY: string = STAGING
  ? "https://manager.staging.cloud.calimero.network/api/directory/package"
  : "https://manager.cloud.calimero.network/api/directory/package";

/** The Calimero App Registry Sylence is published to (`publish-component.yml`). */
export const REGISTRY: string = STAGING ? "https://apps.staging.cloud.calimero.network" : "https://apps.calimero.network";
