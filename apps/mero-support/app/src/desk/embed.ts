import { nodeBasename } from '@calimero-apps/node-served';

/** Where websites load the widget from: this frontend's `widget/widget.js`, wherever it is served. */
export function widgetLoaderUrl(location: Pick<Location, 'href' | 'origin'> = window.location): string {
  return new URL(`${nodeBasename(new URL(location.href), '/')}widget/widget.js`, location.origin).href;
}

/** The tag a website pastes before `</body>`: the loader, the desk, and its public link. */
export function embedCode(loader: string, desk: string, token: string): string {
  return `<script src="${loader}" data-desk="${desk}" data-link="${token}" async></script>`;
}
