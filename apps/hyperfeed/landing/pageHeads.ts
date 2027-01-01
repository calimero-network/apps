import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { APPS, HEADS, type PageHead } from "./src/apps.data";

const SITE = "https://hyperfeed.me";
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** `html`, the site's one page, with `head`'s own title, description, address and picture. */
export function withHead(html: string, head: PageHead): string {
  const set = (from: RegExp, to: string) => {
    if (!from.test(html)) throw new Error(`index.html has no ${from}`);
    html = html.replace(from, () => to);
  };
  set(/<title>[^<]*<\/title>/, `<title>${attr(head.title)}</title>`);
  set(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, `<meta name="description" content="${attr(head.description)}" />\n    <meta property="og:description" content="${attr(head.description)}" />`);
  set(/<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${attr(head.title)}" />`);
  set(/<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${SITE}${head.path}" />\n    <link rel="canonical" href="${SITE}${head.path}" />`);
  if (head.picture)
    set(/<meta property="og:image"[^>]*>/, `<meta property="og:image" content="${SITE}/og/${head.picture}.jpg" />\n    <meta name="twitter:card" content="summary_large_image" />`);
  return html;
}

/**
 * Writes `apps/index.html` and `apps/{slug}/index.html` beside the site's own
 * page: the same page, with the head a search engine or a shared link reads
 * without running it.
 */
export function pageHeads(root: string): Plugin {
  let out = "";
  return {
    name: "hyperfeed-page-heads",
    apply: "build",
    configResolved: (config) => {
      out = join(config.root, config.build.outDir);
    },
    writeBundle: () => {
      const html = readFileSync(join(out, "index.html"), "utf8");
      for (const head of HEADS) {
        mkdirSync(join(out, head.path), { recursive: true });
        writeFileSync(join(out, head.path, "index.html"), withHead(html, head));
      }
      mkdirSync(join(out, "og"), { recursive: true });
      for (const { slug } of APPS) {
        const picture = [`${slug}-poster.jpg`, `${slug}.jpg`].map((f) => join(root, "src/media", f)).find(existsSync);
        if (!picture) throw new Error(`no picture of ${slug} in src/media`);
        copyFileSync(picture, join(out, "og", `${slug}.jpg`));
      }
      const urls = ["/", "/docs", ...HEADS.map((h) => h.path)].map((p) => `  <url><loc>${SITE}${p}</loc></url>`);
      writeFileSync(join(out, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`);
    },
  };
}
