(function () {
  try {
    if (localStorage.getItem('mero-issue-tracker:theme') === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', '#131215');
    }
  } catch (e) {}
})();
