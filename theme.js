// One theme for every page (and the desktop app, which reads the same saved value): light or dark, remembered in
// localStorage under "theme", applied before the page paints, kept in step across tabs/windows, and toggled by the
// button in the corner (added automatically if a page does not have one).
(function () {
  var KEY = 'theme';
  function stored() { try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch (e) { return null; } }
  function system() { return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  function current() { return stored() || system(); }
  var button = null;
  function apply(theme) {
    var dark = theme === 'dark';
    document.documentElement.classList.toggle('dark', dark);
    if (document.body) document.body.classList.toggle('dark', dark);
    if (button) { button.textContent = dark ? '🌞' : '🌙'; button.setAttribute('aria-pressed', String(dark)); }
  }
  apply(current());                                              // before first paint (script is in <head>)
  document.addEventListener('DOMContentLoaded', function () {
    button = document.getElementById('theme-toggle');
    if (!button) {
      button = document.createElement('button');
      button.id = 'theme-toggle';
      button.type = 'button';
      button.setAttribute('aria-label', 'Toggle theme');
      document.body.insertBefore(button, document.body.firstChild);
    }
    button.addEventListener('click', function () {
      var next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) {}
      apply(next);
    });
    apply(current());
  });
  window.addEventListener('storage', function (e) { if (e.key === KEY || e.key === null) apply(current()); });   // other tab/window
  if (window.matchMedia) {
    var mq = matchMedia('(prefers-color-scheme: dark)');
    var follow = function () { if (!stored()) apply(system()); };
    if (mq.addEventListener) mq.addEventListener('change', follow); else if (mq.addListener) mq.addListener(follow);
  }
})();
