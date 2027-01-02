import { isServedByNode, nodeBasename } from '@calimero-apps/node-served';

/**
 * Where websites load the widget from when the desk lists no websites for its package's frame
 * (the fallback, and every desk below cluster version 1.0.13): a page the node serves from the
 * package's own origin on its release's route carries `frame-ancestors 'self'`, so the widget's
 * frame must come from a host of its own: `VITE_SUPPORT_WIDGET_ORIGIN` at build time names it
 * (docs/cluster.md). Without it, this frontend's own `widget/widget.js`, wherever it is served (a
 * host of its own, or the devserver). With websites listed, {@link packageLoaderUrl}.
 */
export function widgetLoaderUrl(
  location: Pick<Location, 'href' | 'origin'> = window.location,
  widgetOrigin: string | undefined = import.meta.env.VITE_SUPPORT_WIDGET_ORIGIN,
): string {
  if (widgetOrigin) return new URL('widget/widget.js', widgetOrigin.endsWith('/') ? widgetOrigin : `${widgetOrigin}/`).href;
  return new URL(`${nodeBasename(new URL(location.href), '/')}widget/widget.js`, location.origin).href;
}

/**
 * The embed code made here would load the widget from the node's own page, which no website may
 * frame: the build names no widget host (`VITE_SUPPORT_WIDGET_ORIGIN`) and the node serves it.
 */
export function widgetUnframeable(
  location: Pick<Location, 'href'> = window.location,
  widgetOrigin: string | undefined = import.meta.env.VITE_SUPPORT_WIDGET_ORIGIN,
): boolean {
  return !widgetOrigin && isServedByNode(new URL(location.href));
}

/**
 * Whether this console is on the package's host, where the node serves the desk's route
 * (`/app/{desk}/…`) and so the widget's marked frame: a page the node serves, or the devserver,
 * which stands in for it on one origin.
 */
export function onPackageHost(
  location: Pick<Location, 'href'> = window.location,
  devserver: boolean = import.meta.env.VITE_SUPPORT_BACKEND === 'devserver',
): boolean {
  return devserver || isServedByNode(new URL(location.href));
}

/**
 * The loader on the desk's own route of the package's host: the widget the signed release marks
 * (`frontend-embed = ["widget/*"]`), which the node lets the desk's listed websites frame from
 * cluster version 1.0.13 (shared/embedSites.ts).
 */
export function packageLoaderUrl(desk: string, location: Pick<Location, 'origin'> = window.location): string {
  return `${location.origin}/app/${encodeURIComponent(desk)}/widget/widget.js`;
}

/** The tag a website pastes before `</body>`: the loader, the desk, and its public link. */
export function embedCode(loader: string, desk: string, token: string): string {
  return `<script src="${loader}" data-desk="${desk}" data-link="${token}" async></script>`;
}
