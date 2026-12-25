(function () {
  try {
    if (localStorage.getItem('mero-support:theme') === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', '#131215');
    }
  } catch (e) {
    // No storage (private mode): the light theme.
  }
})();
