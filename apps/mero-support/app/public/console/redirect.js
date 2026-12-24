// The old console's address, `{base}console/` or `{base}console/index.html`, onward to
// `{base}app/console`, keeping its `#/…` route for the app to map.
(function () {
  var base = location.pathname.replace(/console(\/index\.html|\/)?$/, "");
  location.replace(base + "app/console" + location.search + location.hash);
})();
