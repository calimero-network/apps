/* mero support: the embed loader. Put on any page:
 *
 *   <script src="https://PACKAGE-HOST/app/DESK/widget/widget.js" data-desk="DESK" data-link="PUBLIC-LINK-TOKEN" async></script>
 *
 * It adds a launcher button and opens the messenger in an iframe served from the support
 * origin, so the visitor's key and conversations never live in the host page. The page can
 * call window.MeroSupport.open(), .close(), .identify({ userId, name, email, expires, hash })
 * with a hash its own server computed (HMAC-SHA256(identity secret, the other four, one per
 * line), hex; `expires` in Unix seconds), and .logout() when the user signs out: the widget then
 * forgets this browser's visitor and their conversations, and starts afresh. It also does for
 * another user's identify.
 *
 * Where the frame comes from follows from where this script was loaded from:
 * - from the package's host (the desk's route, /app/DESK/widget/widget.js, or a release's
 *   /VERSION/widget/widget.js on a {label}.{apps domain} host): the frame is the page the signed
 *   release marks, on the desk's route, https://PACKAGE-HOST/app/DESK/widget/frame.html, which the
 *   node lets the websites the desk lists frame (cluster version 1.0.13);
 * - from anywhere else (the widget's own host, the fallback before 1.0.13): frame.html beside
 *   this script, told which website it is on (host), as before.
 */
(function () {
  if (window.MeroSupport) return;
  var script = document.currentScript || document.querySelector("script[data-desk][data-link]");
  var src = new URL(script.src, location.href);
  var origin = src.origin;
  var desk = script.getAttribute("data-desk");
  var link = script.getAttribute("data-link");
  if (!desk || !link) { console.warn("mero support: data-desk and data-link are required"); return; }

  var root = document.createElement("div");
  root.id = "mero-support";
  var shadow = root.attachShadow ? root.attachShadow({ mode: "open" }) : root;
  shadow.innerHTML =
    '<style>' +
    ':host{all:initial}' +
    '.launcher{position:fixed;right:20px;bottom:20px;width:58px;height:58px;border-radius:50%;border:none;cursor:pointer;' +
    'background:var(--c,#2f6fdb);color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.22);display:grid;place-items:center;z-index:2147483646;transition:transform .15s}' +
    '.launcher:hover{transform:scale(1.06)}.launcher svg{width:28px;height:28px}' +
    '.badge{position:absolute;top:-2px;right:-2px;min-width:20px;height:20px;border-radius:10px;background:#e5484d;color:#fff;font:600 12px/20px system-ui,sans-serif;text-align:center;padding:0 5px;display:none}' +
    '.frame{position:fixed;right:20px;bottom:90px;width:380px;height:min(620px,calc(100vh - 110px));border:none;border-radius:16px;' +
    'box-shadow:0 12px 48px rgba(0,0,0,.25);z-index:2147483647;background:#fff;display:none}' +
    '.frame.open{display:block}' +
    '@media (max-width:480px){.frame{right:0;bottom:0;width:100vw;height:100vh;border-radius:0}}' +
    '</style>' +
    '<iframe class="frame" title="Support chat" allow="clipboard-write"></iframe>' +
    '<button class="launcher" aria-label="Open support chat"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.1A8.5 8.5 0 1 1 21 12z"/></svg><span class="badge"></span></button>';
  document.body.appendChild(root);
  var frame = shadow.querySelector(".frame");
  var button = shadow.querySelector(".launcher");
  var badge = shadow.querySelector(".badge");
  // On the package's host the frame is the desk's own route, which the node frames for the listed
  // websites only; the frame reads that list from the node, never from this page. Elsewhere it
  // sits next to this script.
  var onPackage = /^\/app\/[^/]+\/widget\/widget\.js$/.test(src.pathname) || /^[a-z2-7]{52}\./.test(src.hostname);
  frame.src = onPackage
    ? origin + "/app/" + encodeURIComponent(desk) + "/widget/frame.html?desk=" + encodeURIComponent(desk) + "&link=" + encodeURIComponent(link)
    : new URL("frame.html", src).href + "?desk=" + encodeURIComponent(desk) + "&link=" + encodeURIComponent(link) +
      "&host=" + encodeURIComponent(location.origin);
  // The first message names this page to the frame: it answers only once it has one from its
  // parent, on a website the desk lists.
  frame.addEventListener("load", function () { frame.contentWindow.postMessage({ type: "hello" }, origin); });
  if (onPackage) setTimeout(function () {
    if (!ready) console.warn("mero support: the widget did not open. Is " + location.origin + " listed under Websites in the desk's Settings?");
  }, 15000);
  var ready = false, queue = [], open = false;
  var who = null;         // the last identify, said again once the frame has started afresh
  var saidAgain = false;  // once at most, where the frame was another user's
  function post(msg) { if (ready) frame.contentWindow.postMessage(msg, origin); else queue.push(msg); }
  function setOpen(v) {
    open = v;
    frame.classList.toggle("open", v);
    button.setAttribute("aria-label", v ? "Close support chat" : "Open support chat");
    post({ type: v ? "open" : "closed" });
  }
  button.addEventListener("click", function () { setOpen(!open); });
  window.addEventListener("message", function (e) {
    if (e.origin !== origin || e.source !== frame.contentWindow || !e.data) return;
    var m = e.data;
    if (m.type === "ready") {
      ready = true;
      if (m.color) root.style.setProperty("--c", m.color), button.style.background = m.color;
      queue.splice(0).forEach(post);
    } else if (m.type === "unread") {
      badge.textContent = m.count > 9 ? "9+" : String(m.count);
      badge.style.display = m.count > 0 && !open ? "block" : "none";
    } else if (m.type === "restart") {
      // The frame loads again with a new visitor key, and hears where things stand once ready.
      ready = false;
      badge.style.display = "none";
      if (m.why === "other-tab" || (m.why === "other-user" && saidAgain)) who = null;
      if (m.why === "other-user") saidAgain = true;
      queue = [{ type: open ? "open" : "closed" }];
      if (who) queue.push({ type: "identify", who: who });
    } else if (m.type === "close") {
      setOpen(false);
    }
  });
  window.MeroSupport = {
    open: function () { setOpen(true); },
    close: function () { setOpen(false); },
    identify: function (user) {
      who = user;
      saidAgain = false;
      post({ type: "identify", who: user });
    },
    logout: function () {
      who = null;
      queue = queue.filter(function (m) { return m.type !== "identify"; });
      badge.style.display = "none";
      post({ type: "logout" });
    },
  };
})();
