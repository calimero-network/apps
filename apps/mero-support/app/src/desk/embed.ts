import { isServedByNode, nodeBasename } from '@calimero-apps/node-served';

/**
 * Where websites load the widget from. A page the node serves from the package's own origin
 * cannot be framed by another site (the node's content security policy says
 * `frame-ancestors 'self'`), so the widget's frame must come from a host of its own:
 * `VITE_SUPPORT_WIDGET_ORIGIN` at build time names it (docs/cluster.md). Without it, this
 * frontend's own `widget/widget.js`, wherever it is served (a host of its own, or the devserver).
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

/** The tag a website pastes before `</body>`: the loader, the desk, and its public link. */
export function embedCode(loader: string, desk: string, token: string): string {
  return `<script src="${loader}" data-desk="${desk}" data-link="${token}" async></script>`;
}
