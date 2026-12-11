/**
 * A collection's review as something to share: the same best fit, ranking and
 * per-call reviews the page shows, as Markdown (to paste into a chat or save
 * as .md) or as a standalone HTML page to print or save as PDF.
 */
import type { Brief, FolderMeeting, Report, Review } from "../generated/client";
import { fallbackReason, rankReviews } from "./lens";
import { formatClock, formatWhen } from "./transcript";

/** What the page shows, worked out once for the page and for every export. */
export interface LensSummary {
  ordered: Review[];
  best: Review | undefined;
  reason: string;
  risk: ReadonlyMap<string, string>;
  title: ReadonlyMap<string, string>;
}

export function summarizeLens(items: readonly FolderMeeting[], reviews: readonly Review[], report: Report | null): LensSummary {
  const title = new Map(items.map((i) => [i.meeting.id, i.meeting.title]));
  const byId = new Map(reviews.map((r) => [r.meetingId, r]));
  // The comparison's order when it covers every review, else the scores'.
  const ordered =
    report && report.order.length === reviews.length && report.order.every((id) => byId.has(id)) ? report.order.map((id) => byId.get(id)!) : rankReviews(reviews);
  const best = report?.best ? byId.get(report.best) : ordered[0];
  const reason = report?.best && report.reason ? report.reason : fallbackReason(ordered);
  const risk = new Map(report?.risks.map((r) => [r.meetingId, r.text]) ?? []);
  return { ordered, best, reason, risk, title };
}

export interface LensExport {
  collection: string;
  brief: Brief;
  summary: LensSummary;
  /** When the comparison was saved; empty: not compared yet. */
  comparedAt: string;
  locale?: string;
}

const DISCLAIMER = "A recommendation from the scores and the evidence, not a decision. Read the answers before you choose.";
const dash = (n: number | null | undefined) => (n === null || n === undefined ? "—" : String(n));
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** The review as Markdown. */
export function lensMarkdown({ collection, brief, summary, comparedAt, locale }: LensExport): string {
  const { ordered, best, reason, risk, title } = summary;
  const criteria = brief.criteria.map((c) => c.name);
  const out: string[] = [`# ${collection}: interview review`, ""];
  const meta = [brief.role.trim(), comparedAt ? `Compared ${formatWhen(comparedAt, locale)}` : ""].filter(Boolean);
  if (meta.length) out.push(meta.join(" · "), "");
  if (best) {
    out.push(`## Best fit: ${best.name} (${best.overall}/100)`, "", `Call: ${title.get(best.meetingId) ?? "—"}`, "", reason, "", `_${DISCLAIMER}_`, "");
  }
  if (ordered.length) {
    out.push("## Ranking", "");
    out.push(`| # | Candidate | Overall | Attitude | Knowledge |${criteria.map((c) => ` ${cell(c)} |`).join("")}`);
    out.push(`|---|---|---|---|---|${criteria.map(() => "---|").join("")}`);
    ordered.forEach((r, i) => {
      const by = new Map(r.criteria.map((c) => [c.name, c.score]));
      out.push(
        `| ${i + 1} | ${cell(r.name)} | ${r.overall} | ${dash(r.attitude?.score)} | ${dash(r.knowledge)} |${criteria.map((c) => ` ${dash(by.get(c))} |`).join("")}`,
      );
    });
    out.push("");
  }
  for (const r of ordered) {
    out.push(`## ${r.name}: ${r.overall}/100`, "", `Call: ${title.get(r.meetingId) ?? "—"} · Attitude ${dash(r.attitude?.score)} · Knowledge ${dash(r.knowledge)}`, "");
    if (r.summary) out.push(r.summary, "");
    const main = risk.get(r.meetingId) || r.risk;
    if (main) out.push(`**Main risk:** ${main}`, "");
    if (r.criteria.length) {
      out.push("**Criteria**", "");
      for (const c of r.criteria) out.push(`- ${c.name}: ${c.score}${c.note ? `. ${c.note}` : ""}`);
      out.push("");
    }
    if (r.answers.length) {
      out.push("**Answers**", "");
      for (const a of r.answers) {
        out.push(`- ${a.question}: ${a.score}${a.note ? `. ${a.note}` : ""}`);
        for (const q of a.quotes) out.push(`  > "${q.text}" (${formatClock(q.startMs)})`);
      }
      out.push("");
    }
    if (r.attitude?.note) out.push(`Attitude: ${r.attitude.note}`, "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The review as one standalone HTML page, laid out for paper (A4 or Letter). */
export function lensHtml({ collection, brief, summary, comparedAt, locale }: LensExport): string {
  const { ordered, best, reason, risk, title } = summary;
  const criteria = brief.criteria.map((c) => c.name);
  const meta = [brief.role.trim(), comparedAt ? `Compared ${formatWhen(comparedAt, locale)}` : ""].filter(Boolean).map(esc).join(" · ");
  const rows = ordered
    .map((r, i) => {
      const by = new Map(r.criteria.map((c) => [c.name, c.score]));
      return `<tr><td>${i + 1}</td><th scope="row">${esc(r.name)}</th><td class="num strong">${r.overall}</td><td class="num">${dash(r.attitude?.score)}</td><td class="num">${dash(r.knowledge)}</td>${criteria.map((c) => `<td class="num">${dash(by.get(c))}</td>`).join("")}</tr>`;
    })
    .join("");
  const cards = ordered
    .map((r) => {
      const main = risk.get(r.meetingId) || r.risk;
      const crit = r.criteria.length
        ? `<h4>Criteria</h4><ul>${r.criteria.map((c) => `<li><b>${esc(c.name)}: ${c.score}</b>${c.note ? `. ${esc(c.note)}` : ""}</li>`).join("")}</ul>`
        : "";
      const answers = r.answers.length
        ? `<h4>Answers</h4><ul>${r.answers
            .map(
              (a) =>
                `<li><b>${esc(a.question)}: ${a.score}</b>${a.note ? `. ${esc(a.note)}` : ""}${a.quotes.map((q) => `<blockquote>“${esc(q.text)}” <span class="dim">${formatClock(q.startMs)}</span></blockquote>`).join("")}</li>`,
            )
            .join("")}</ul>`
        : "";
      return `<section class="call"><h3>${esc(r.name)} <span class="score">${r.overall}/100</span></h3><p class="dim">${esc(title.get(r.meetingId) ?? "—")} · Attitude ${dash(r.attitude?.score)} · Knowledge ${dash(r.knowledge)}</p>${r.summary ? `<p>${esc(r.summary)}</p>` : ""}${main ? `<p><b>Main risk:</b> ${esc(main)}</p>` : ""}${crit}${answers}${r.attitude?.note ? `<p class="dim">Attitude: ${esc(r.attitude.note)}</p>` : ""}</section>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(collection)}: interview review</title>
<style>
@page { margin: 16mm; }
* { box-sizing: border-box; }
body { font: 11pt/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #111; margin: 0; }
h1 { font-size: 18pt; margin: 0 0 2pt; }
h2 { font-size: 13pt; margin: 18pt 0 6pt; }
h3 { font-size: 12pt; margin: 0 0 2pt; display: flex; justify-content: space-between; }
h4 { font-size: 10pt; margin: 8pt 0 2pt; text-transform: uppercase; letter-spacing: .04em; color: #555; }
p { margin: 4pt 0; }
ul { margin: 0; padding-left: 14pt; }
li { margin: 2pt 0; }
.dim { color: #666; }
.best { border: 1px solid #ddd; border-radius: 6pt; padding: 10pt 12pt; margin-top: 12pt; }
.best .score, h3 .score { font-weight: 700; }
table { border-collapse: collapse; width: 100%; font-size: 10pt; }
th, td { border-bottom: 1px solid #e5e5e5; padding: 4pt 6pt; text-align: left; }
thead th { border-bottom: 1.5px solid #999; font-weight: 600; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.strong { font-weight: 700; }
.call { border-top: 1px solid #ddd; padding-top: 10pt; margin-top: 12pt; break-inside: avoid-page; }
blockquote { margin: 2pt 0 2pt 4pt; padding-left: 8pt; border-left: 2px solid #ccc; color: #333; }
</style></head><body>
<h1>${esc(collection)}: interview review</h1>
${meta ? `<p class="dim">${meta}</p>` : ""}
${best ? `<div class="best"><h2 style="margin:0 0 4pt">Best fit: ${esc(best.name)} <span class="score">${best.overall}/100</span></h2><p class="dim">${esc(title.get(best.meetingId) ?? "—")}</p><p>${esc(reason)}</p><p class="dim">${esc(DISCLAIMER)}</p></div>` : ""}
${ordered.length ? `<h2>Ranking</h2><table><thead><tr><th>#</th><th>Candidate</th><th class="num">Overall</th><th class="num">Attitude</th><th class="num">Knowledge</th>${criteria.map((c) => `<th class="num">${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>` : ""}
${cards}
</body></html>`;
}

/** Opens the browser's print dialog on `html` (Save as PDF is one of its choices), in a hidden frame so no popup is blocked. */
export function printHtml(html: string, doc: Document = document): HTMLIFrameElement {
  const frame = doc.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  let gone = false;
  const remove = () => {
    if (gone) return;
    gone = true;
    frame.remove();
  };
  frame.addEventListener(
    "load",
    () => {
      const win = frame.contentWindow;
      if (!win) return remove();
      win.addEventListener("afterprint", () => setTimeout(remove, 500), { once: true });
      win.focus();
      win.print();
      // Some browsers fire no afterprint for a frame.
      setTimeout(remove, 60_000);
    },
    { once: true },
  );
  frame.srcdoc = html;
  doc.body.append(frame);
  return frame;
}
