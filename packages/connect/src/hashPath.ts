/**
 * A page of an app named after the `#` of its front page:
 * `https://docs.hyperfeed.me/#/app/<ws>/f/<folder>/d/<doc>?b=<block>` is
 * `/app/<ws>/f/<folder>/d/<doc>#b=<block>`. The phone apps share this form: a
 * cluster serves an app's pages under its release
 * (`https://docs.hyperfeed.me/1.2.0/app/…`), which they do not know, and the
 * front page, the one address without it, forwards to the newest release and
 * keeps the fragment
 * (https://calimero-network.github.io/core/build/guides/frontends/).
 */

/**
 * The page `url`'s fragment names, under `base` (the app's base path, ending
 * in `/`), or `null` when it names none that starts with `prefix`. What
 * follows the fragment's first `?` becomes the page's own fragment.
 */
export function fromHashPath(url: URL, prefix: string, base = "/"): URL | null {
  if (url.pathname !== base) return null;
  const named = url.hash.slice(1);
  if (!prefix.startsWith("/") || !named.startsWith(prefix)) return null;
  const at = named.indexOf("?");
  const page = new URL(url.origin);
  page.pathname = base + (at < 0 ? named : named.slice(0, at)).slice(1);
  page.search = url.search;
  page.hash = at < 0 ? "" : named.slice(at + 1);
  return page;
}

/** Goes to the page the address's fragment names, before the router reads it. */
export function captureHashPath(prefix: string, base = "/"): void {
  const page = fromHashPath(new URL(window.location.href), prefix, base);
  if (page) window.history.replaceState(window.history.state, "", page);
}
