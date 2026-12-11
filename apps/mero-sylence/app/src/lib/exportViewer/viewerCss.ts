/** The offline viewer's stylesheet (assets/viewer.css in an export): light, like the app. */
export const VIEWER_CSS = `:root {
  --bg: #fbfaf7;
  --surface: #ffffff;
  --sunken: #f3f1ec;
  --border: #e6e3dc;
  --border-strong: #d6d2c9;
  --text: #1b1b1f;
  --text-2: #3d3d44;
  --dim: #55555d;
  --faint: #9a9890;
  --ink: #111113;
  --on-ink: #fbfaf7;
  --coral: #ff5b35;
  --mark: #ffe9a8;
  --pos: #257de0;
  --r-sm: 6px;
  --r: 8px;
  --r-lg: 12px;
  --font: "Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace;
  color-scheme: light;
}

* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 15px/1.55 var(--font);
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; }
:focus-visible { outline: 2px solid var(--coral); outline-offset: 2px; border-radius: 4px; }
.noscript { max-width: 640px; margin: 48px auto; padding: 0 20px; color: var(--dim); }

.wrap { max-width: 1120px; margin: 0 auto; padding: 24px 20px 64px; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 20px; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 650; letter-spacing: -0.01em; text-decoration: none; }
.brand-mark { width: 24px; height: 24px; border-radius: 7px; background: var(--ink); color: var(--on-ink); display: grid; place-items: center; }
.read-only { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dim); border: 1px solid var(--border); background: var(--surface); border-radius: 999px; padding: 3px 10px; }

.icon { width: 16px; height: 16px; flex: none; stroke: currentColor; fill: none; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }

h1 { font-size: 28px; line-height: 1.2; letter-spacing: -0.02em; margin: 0 0 6px; font-weight: 680; }
h2 { font-size: 15px; margin: 0 0 12px; font-weight: 640; letter-spacing: -0.005em; }
.dim { color: var(--dim); }
.small { font-size: 13px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 14px; color: var(--dim); font-size: 13px; }
.meta > span { display: inline-flex; align-items: center; gap: 6px; }

.card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 18px 20px; }
.stack > * + * { margin-top: 16px; }

.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--text-2); border-radius: 999px; padding: 4px 11px; font: inherit; font-size: 13px; cursor: pointer; }
.chip:hover { border-color: var(--border-strong); }
.chip[aria-pressed="true"] { background: var(--ink); border-color: var(--ink); color: var(--on-ink); }
.chip .count { color: inherit; opacity: 0.6; font-variant-numeric: tabular-nums; }
.tag { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--dim); background: var(--sunken); border-radius: 999px; padding: 2px 9px; }

.search { position: relative; flex: 1; min-width: 220px; }
.search .icon { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--faint); }
.search input { width: 100%; font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: var(--r); padding: 9px 12px 9px 36px; }
.search input:focus { outline: none; border-color: var(--ink); box-shadow: 0 0 0 3px rgba(17, 17, 19, 0.06); }

/* index */
.index-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
.toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-bottom: 14px; }
.list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.row-link { display: block; text-decoration: none; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 14px 18px; transition: border-color 0.15s, box-shadow 0.15s; }
.row-link:hover { border-color: var(--border-strong); box-shadow: 0 1px 2px rgba(17, 17, 19, 0.04), 0 6px 16px rgba(17, 17, 19, 0.05); }
.row-top { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
.row-title { font-weight: 620; font-size: 15.5px; }
.row-summary { margin: 6px 0 8px; color: var(--text-2); font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.row-foot { display: flex; flex-wrap: wrap; gap: 6px; }
.empty { text-align: center; color: var(--dim); padding: 40px 0; }
mark { background: var(--mark); color: inherit; border-radius: 3px; padding: 0 1px; }

/* meeting */
.back { display: inline-flex; align-items: center; gap: 6px; color: var(--dim); text-decoration: none; font-size: 14px; margin-bottom: 14px; }
.back:hover { color: var(--text); }
.meeting-head { margin-bottom: 18px; }
.meeting-head .chips { margin-top: 10px; }
.player { position: sticky; top: 0; z-index: 2; background: var(--bg); padding: 10px 0; margin-bottom: 8px; }
.player-card { display: flex; align-items: center; gap: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 10px 14px; }
.player audio { flex: 1; min-width: 0; height: 36px; }
.files { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.file-link { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-2); text-decoration: none; border: 1px solid var(--border); background: var(--surface); border-radius: var(--r); padding: 5px 10px; }
.file-link:hover { border-color: var(--border-strong); color: var(--text); }
.notice { display: flex; align-items: center; gap: 8px; color: var(--dim); font-size: 13px; background: var(--sunken); border-radius: var(--r); padding: 9px 12px; }

.layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 20px; align-items: start; }
.side { display: grid; gap: 16px; position: sticky; top: 76px; }
@media (max-width: 900px) {
  .layout { grid-template-columns: 1fr; }
  .side { position: static; order: -1; }
}

.summary { white-space: pre-wrap; color: var(--text-2); font-size: 14px; margin: 0; }
.actions { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.actions li { display: flex; gap: 10px; align-items: flex-start; font-size: 14px; }
.box { width: 16px; height: 16px; margin-top: 2px; border-radius: 4px; border: 1.5px solid var(--border-strong); flex: none; display: grid; place-items: center; }
.box.done { background: var(--ink); border-color: var(--ink); color: var(--on-ink); }
.box .icon { width: 12px; height: 12px; stroke-width: 2.2; }
.actions .done-text { color: var(--faint); text-decoration: line-through; }
.assignee { color: var(--dim); font-size: 12.5px; }

.person + .person { border-top: 1px solid var(--border); margin-top: 14px; padding-top: 14px; }
.person-head { display: flex; align-items: center; gap: 10px; }
.avatar { width: 28px; height: 28px; border-radius: 50%; background: var(--sunken); color: var(--text-2); display: grid; place-items: center; font-size: 12px; font-weight: 640; flex: none; }
.person-name { font-weight: 620; font-size: 14px; }
.person p { margin: 8px 0 0; font-size: 13.5px; color: var(--text-2); }
.person ul { margin: 8px 0 0; padding-left: 18px; font-size: 13.5px; color: var(--text-2); }
.bars { display: grid; gap: 4px; margin-top: 8px; }
.bar { display: grid; grid-template-columns: 84px 1fr 36px; gap: 8px; align-items: center; font-size: 12px; color: var(--dim); }
.bar-track { height: 6px; border-radius: 999px; background: var(--sunken); overflow: hidden; }
.bar-fill { height: 100%; border-radius: 999px; background: var(--pos); width: 0; }
.bar-num { text-align: right; font-variant-numeric: tabular-nums; }
.talk { display: grid; gap: 6px; }

.transcript-tools { display: flex; gap: 10px; align-items: center; margin-bottom: 12px; }
.lines { list-style: none; margin: 0; padding: 0; }
.line { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 12px; padding: 8px 10px; border-radius: var(--r); }
.line + .line { margin-top: 2px; }
.line.playing { background: var(--sunken); }
.line.playing .stamp { color: var(--text); border-color: var(--border-strong); }
.stamp { align-self: start; font: 12px/1 var(--mono); color: var(--dim); background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 5px 8px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; justify-content: center; }
.stamp:hover { border-color: var(--border-strong); color: var(--text); }
.stamp[disabled] { cursor: default; }
.stamp .icon { width: 10px; height: 10px; }
.speaker { font-weight: 620; font-size: 13px; }
.said { margin: 2px 0 0; font-size: 14.5px; color: var(--text-2); }
.hidden { display: none; }
footer.foot { margin-top: 40px; color: var(--faint); font-size: 12px; text-align: center; }

@media (prefers-reduced-motion: reduce) { * { transition: none !important; scroll-behavior: auto !important; } }
@media print {
  .player, .transcript-tools, .search, .chips button { display: none !important; }
  .layout { grid-template-columns: 1fr; }
  .card, .row-link { border-color: #ccc; }
}
`;
