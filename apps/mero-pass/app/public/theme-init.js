try {
  if (localStorage.getItem('mero-pass:theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    document
      .querySelector('meta[name="theme-color"]')
      .setAttribute('content', '#131215');
  }
} catch (e) {}
