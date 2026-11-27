// Runs before the page draws, so there's no flash of the wrong theme or mode.
// Default look is Ghost; ?theme=midnight or ?theme=terminal previews the others (this tab only).
(function () {
  var root = document.documentElement;
  var ss = window.sessionStorage;
  try {
    var q = new URLSearchParams(location.search).get('theme');
    if (q === 'ghost' || q === 'midnight' || q === 'terminal') ss.setItem('neversaved.theme', q);
    var theme = ss.getItem('neversaved.theme') || 'ghost';
    if (theme === 'terminal') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', theme);
    if (theme === 'ghost') {
      var mode = ss.getItem('neversaved.mode') ||
        (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      root.setAttribute('data-mode', mode);
    }
  } catch (e) { /* storage blocked: keep the Ghost default from the HTML */ }
})();
