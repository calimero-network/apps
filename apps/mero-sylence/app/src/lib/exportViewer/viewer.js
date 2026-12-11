/* Sylence offline viewer. Reads the page's inlined JSON (#sylence-data) and draws it.
 * View only: no forms, no network, no storage. Text goes in through textContent only. */
(function () {
  "use strict";

  var holder = document.getElementById("sylence-data");
  var root = document.getElementById("app");
  if (!holder || !root) return;
  var data;
  try {
    data = JSON.parse(holder.textContent || "{}");
  } catch (_e) {
    root.textContent = "This page's data could not be read.";
    return;
  }

  var SVG = "http://www.w3.org/2000/svg";
  var ICONS = {
    left: "M10 3 5 8l5 5",
    search: "M7 12.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM14.5 14.5 11 11",
    check: "m3 8.5 3 3 7-7",
    play: "M5 3.5v9l7-4.5-7-4.5Z",
    file: "M9 1.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5L9 1.5ZM9 1.5V5h3.5",
    wave: "M2 8h1.5M5 5v6M8 3v10M11 5.5v5M14 8h-1",
    eye: "M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8ZM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
    info: "M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM8 7.2v4M8 4.9h0",
    folder: "M1.5 4.5a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-8Z",
    clock: "M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM8 4.5V8l2.5 1.5",
  };

  function icon(name) {
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(SVG, "path");
    path.setAttribute("d", ICONS[name] || "");
    svg.appendChild(path);
    return svg;
  }

  /** An element: el("p", { class: "x" }, "text", child, …). */
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k) || attrs[k] == null || attrs[k] === false) continue;
        if (k === "text") node.textContent = attrs[k];
        else node.setAttribute(k, attrs[k] === true ? "" : String(attrs[k]));
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return node;
  }

  function words(q) {
    return String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  }

  function matches(text, ws) {
    var t = String(text || "").toLowerCase();
    for (var i = 0; i < ws.length; i++) if (t.indexOf(ws[i]) < 0) return false;
    return true;
  }

  /** `text` with every word of `ws` in a <mark>, as nodes. */
  function highlighted(text, ws) {
    var frag = document.createDocumentFragment();
    if (!ws.length) {
      frag.appendChild(document.createTextNode(text));
      return frag;
    }
    var escaped = ws.slice().sort(function (a, b) { return b.length - a.length; }).map(function (w) {
      return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    });
    var parts = String(text).split(new RegExp("(" + escaped.join("|") + ")", "gi"));
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      frag.appendChild(i % 2 ? el("mark", null, parts[i]) : document.createTextNode(parts[i]));
    }
    return frag;
  }

  function clock(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = String(total % 60);
    if (s.length < 2) s = "0" + s;
    if (h > 0) return h + ":" + (m < 10 ? "0" + m : m) + ":" + s;
    return m + ":" + s;
  }

  function initials(name) {
    var parts = String(name || "?").trim().split(/\s+/);
    return ((parts[0] || "?").charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")).toUpperCase();
  }

  function topbar(homeHref) {
    var brand = homeHref
      ? el("a", { class: "brand", href: homeHref }, el("span", { class: "brand-mark" }, icon("wave")), "Sylence")
      : el("span", { class: "brand" }, el("span", { class: "brand-mark" }, icon("wave")), "Sylence");
    return el("header", { class: "topbar" }, brand, el("span", { class: "read-only", title: "An offline copy. Nothing here can be changed." }, icon("eye"), "Read-only copy"));
  }

  function footer() {
    return el("footer", { class: "foot" }, "Exported from Sylence on " + (data.exportedAt || "") + ". This copy works offline and cannot be edited.");
  }

  // ── index ────────────────────────────────────────────────────────────────

  function renderIndex() {
    var meetings = data.meetings || [];
    var collections = data.collections || [];
    var state = { q: "", collection: null };
    var wrap = el("div", { class: "wrap" });
    wrap.appendChild(topbar(null));

    var head = el(
      "div",
      { class: "index-head" },
      el(
        "div",
        null,
        el("h1", { text: data.workspace || "Workspace" }),
        el(
          "p",
          { class: "dim small" },
          meetings.length + (meetings.length === 1 ? " meeting" : " meetings") + (data.part ? " · part " + data.part.n + " of " + data.part.of : ""),
        ),
      ),
    );
    wrap.appendChild(head);

    var input = el("input", { type: "search", placeholder: "Search titles, summaries and people", "aria-label": "Search meetings", autocomplete: "off" });
    var toolbar = el("div", { class: "toolbar" }, el("label", { class: "search" }, icon("search"), input));
    wrap.appendChild(toolbar);

    var chips = null;
    if (collections.length) {
      chips = el("div", { class: "chips", role: "group", "aria-label": "Collections" });
      wrap.appendChild(el("div", { class: "toolbar" }, chips));
    }

    var list = el("ul", { class: "list" });
    var empty = el("p", { class: "empty hidden" });
    wrap.appendChild(list);
    wrap.appendChild(empty);
    wrap.appendChild(footer());

    function drawChips() {
      if (!chips) return;
      chips.textContent = "";
      var all = el("button", { type: "button", class: "chip", "aria-pressed": state.collection === null ? "true" : "false" }, "All meetings");
      all.addEventListener("click", function () { state.collection = null; draw(); });
      chips.appendChild(all);
      collections.forEach(function (c, i) {
        var b = el("button", { type: "button", class: "chip", "aria-pressed": state.collection === i ? "true" : "false" }, icon("folder"), c.name, el("span", { class: "count" }, String(c.slugs.length)));
        b.addEventListener("click", function () { state.collection = state.collection === i ? null : i; draw(); });
        chips.appendChild(b);
      });
    }

    function draw() {
      drawChips();
      var ws = words(state.q);
      var inCollection = state.collection === null ? null : collections[state.collection].slugs;
      list.textContent = "";
      var shown = 0;
      meetings.forEach(function (m) {
        if (inCollection && inCollection.indexOf(m.slug) < 0) return;
        var hay = [m.title, m.summary, (m.people || []).join(" "), (m.collections || []).join(" ")].join(" ");
        if (!matches(hay, ws)) return;
        shown++;
        var meta = el("span", { class: "meta" });
        if (m.duration) meta.appendChild(el("span", null, icon("clock"), m.duration));
        var foot = el("div", { class: "row-foot" });
        foot.appendChild(el("span", { class: "tag" }, m.platform));
        if (m.actions) foot.appendChild(el("span", { class: "tag" }, icon("check"), m.openActions + " open of " + m.actions));
        if (!m.hasAudio) foot.appendChild(el("span", { class: "tag" }, "No recording"));
        (m.collections || []).forEach(function (c) { foot.appendChild(el("span", { class: "tag" }, icon("folder"), c)); });
        var summary = m.summary ? el("p", { class: "row-summary" }, highlighted(m.summary, ws)) : null;
        list.appendChild(
          el(
            "li",
            null,
            el(
              "a",
              { class: "row-link", href: "meetings/" + encodeURIComponent(m.slug) + ".html" },
              el("div", { class: "row-top" }, el("span", { class: "row-title" }, highlighted(m.title, ws)), meta),
              el("div", { class: "meta" }, el("span", null, m.when)),
              summary,
              foot,
            ),
          ),
        );
      });
      empty.textContent = meetings.length === 0 ? "No meetings in this export." : "No meetings match.";
      empty.className = shown ? "empty hidden" : "empty";
    }

    input.addEventListener("input", function () { state.q = input.value; draw(); });
    draw();
    root.appendChild(wrap);
  }

  // ── meeting ──────────────────────────────────────────────────────────────

  function section(title) {
    var s = el("section", { class: "card" }, el("h2", { text: title }));
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) s.appendChild(arguments[i]);
    return s;
  }

  function renderMeeting() {
    var m = data.meeting || {};
    var segments = data.segments || [];
    var wrap = el("div", { class: "wrap" });
    wrap.appendChild(topbar("../index.html"));
    wrap.appendChild(el("a", { class: "back", href: "../index.html" }, icon("left"), "All meetings"));

    var meta = el("div", { class: "meta" });
    if (m.when) meta.appendChild(el("span", null, m.when));
    if (m.platform) meta.appendChild(el("span", null, m.platform));
    if (m.duration) meta.appendChild(el("span", null, icon("clock"), m.duration));
    var head = el("header", { class: "meeting-head" }, el("h1", { text: m.title || "Meeting" }), meta);
    if ((data.collections || []).length) {
      var cs = el("div", { class: "chips" });
      data.collections.forEach(function (c) { cs.appendChild(el("span", { class: "tag" }, icon("folder"), c)); });
      head.appendChild(cs);
    }
    var files = el("div", { class: "files" });
    files.appendChild(el("a", { class: "file-link", href: data.markdown, download: true }, icon("file"), "Transcript (.md)"));
    if (data.audio) files.appendChild(el("a", { class: "file-link", href: data.audio.src, download: true }, icon("wave"), "Recording"));
    head.appendChild(files);
    wrap.appendChild(head);

    var audio = null;
    if (data.audio) {
      audio = el("audio", { controls: true, preload: "metadata", src: data.audio.src });
      wrap.appendChild(el("div", { class: "player" }, el("div", { class: "player-card" }, audio)));
    } else {
      wrap.appendChild(el("p", { class: "notice" }, icon("info"), data.audioNote || "This meeting has no recording."));
    }

    // Side: summary, action items, people.
    var side = el("aside", { class: "side" });
    side.appendChild(section("Summary", m.summary ? el("p", { class: "summary" }, m.summary) : el("p", { class: "dim small" }, "No summary.")));

    var actions = data.actions || [];
    var al = el("ul", { class: "actions" });
    actions.forEach(function (a) {
      var box = el("span", { class: a.done ? "box done" : "box", role: "img", "aria-label": a.done ? "Done" : "Open" }, a.done ? icon("check") : null);
      al.appendChild(el("li", null, box, el("div", null, el("span", { class: a.done ? "done-text" : null }, a.text), a.assignee ? el("div", { class: "assignee" }, a.assignee) : null)));
    });
    side.appendChild(section("Action items", actions.length ? al : el("p", { class: "dim small" }, "No action items.")));

    var people = data.people || [];
    var speakers = data.speakers || [];
    var pbody = el("div");
    if (speakers.length) {
      var totalTalk = speakers.reduce(function (n, s) { return n + s.talkMs; }, 0) || 1;
      var talk = el("div", { class: "talk" });
      speakers.forEach(function (s) {
        var fill = el("div", { class: "bar-fill" });
        fill.style.width = Math.round((s.talkMs / totalTalk) * 100) + "%";
        talk.appendChild(el("div", { class: "bar" }, el("span", null, s.name), el("div", { class: "bar-track" }, fill), el("span", { class: "bar-num" }, Math.round((s.talkMs / totalTalk) * 100) + "%")));
      });
      pbody.appendChild(el("p", { class: "dim small" }, "Talk time"));
      pbody.appendChild(talk);
    }
    people.forEach(function (p) {
      var card = el("div", { class: "person" }, el("div", { class: "person-head" }, el("span", { class: "avatar" }, initials(p.name)), el("div", null, el("div", { class: "person-name" }, p.name), p.tone ? el("div", { class: "assignee" }, p.tone) : null)));
      if (p.profile) card.appendChild(el("p", null, p.profile));
      if ((p.keyPoints || []).length) {
        var ul = el("ul");
        p.keyPoints.forEach(function (k) { ul.appendChild(el("li", null, k)); });
        card.appendChild(ul);
      }
      if ((p.emotions || []).length) {
        var bars = el("div", { class: "bars" });
        p.emotions.forEach(function (e) {
          var share = Math.max(0, Math.min(1, Number(e.share) || 0));
          var fill = el("div", { class: "bar-fill" });
          fill.style.width = Math.round(share * 100) + "%";
          bars.appendChild(el("div", { class: "bar" }, el("span", null, e.label || ""), el("div", { class: "bar-track" }, fill), el("span", { class: "bar-num" }, Math.round(share * 100) + "%")));
        });
        card.appendChild(bars);
      }
      pbody.appendChild(card);
    });
    side.appendChild(section("People", speakers.length || people.length ? pbody : el("p", { class: "dim small" }, "No one spoke yet.")));

    // Transcript.
    var find = el("input", { type: "search", placeholder: "Find in transcript", "aria-label": "Find in transcript", autocomplete: "off" });
    var lines = el("ol", { class: "lines" });
    var rows = [];
    segments.forEach(function (s) {
      var stamp = el("button", { type: "button", class: "stamp", "aria-label": "Play from " + clock(s.startMs), disabled: !audio }, audio ? icon("play") : null, clock(s.startMs));
      if (audio) {
        stamp.addEventListener("click", function () {
          audio.currentTime = s.startMs / 1000;
          var p = audio.play();
          if (p && p.catch) p.catch(function () {});
        });
      }
      var said = el("p", { class: "said" }, s.text);
      var li = el("li", { class: "line" }, stamp, el("div", null, el("div", { class: "speaker" }, s.speaker), said));
      lines.appendChild(li);
      rows.push({ li: li, said: said, s: s });
    });
    var noLines = el("p", { class: "dim small" + (segments.length ? " hidden" : "") }, segments.length ? "No lines match." : "No transcript.");
    var transcript = section("Transcript", el("div", { class: "transcript-tools" }, el("label", { class: "search" }, icon("search"), find)), lines, noLines);
    if (!segments.length) transcript.querySelector(".transcript-tools").className = "hidden";

    find.addEventListener("input", function () {
      var ws = words(find.value);
      var shown = 0;
      rows.forEach(function (r) {
        var hit = matches(r.s.text + " " + r.s.speaker, ws);
        r.li.className = hit ? r.li.className.replace(" hidden", "") : r.li.className.replace(" hidden", "") + " hidden";
        r.said.textContent = "";
        r.said.appendChild(highlighted(r.s.text, ws));
        if (hit) shown++;
      });
      noLines.className = "dim small" + (shown ? " hidden" : "");
    });

    // The playing line follows the recording.
    if (audio) {
      var playing = -1;
      audio.addEventListener("timeupdate", function () {
        var t = audio.currentTime * 1000;
        var at = -1;
        for (var i = 0; i < rows.length; i++) if (rows[i].s.startMs <= t) at = i;
        if (at === playing) return;
        if (playing >= 0) rows[playing].li.classList.remove("playing");
        playing = at;
        if (at >= 0) rows[at].li.classList.add("playing");
      });
    }

    wrap.appendChild(el("div", { class: "layout" }, el("div", { class: "main" }, transcript), side));
    wrap.appendChild(footer());
    root.appendChild(wrap);
  }

  if (document.body.getAttribute("data-page") === "meeting") renderMeeting();
  else renderIndex();
})();
