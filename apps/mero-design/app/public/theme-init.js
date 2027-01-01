try {
  if (localStorage.getItem("mero-design:theme") === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#0b0e18");
  }
} catch (e) {}
