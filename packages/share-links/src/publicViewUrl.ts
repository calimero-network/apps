/** The public route of view `method` of `app`: the arguments travel in the query string. */
export function publicViewUrl(nodeUrl: string, app: string, method: string, args: unknown): string {
  return `${nodeUrl.replace(/\/+$/, "")}/apps/${encodeURIComponent(app)}/public/${encodeURIComponent(method)}?args=${encodeURIComponent(JSON.stringify(args ?? {}))}`;
}
