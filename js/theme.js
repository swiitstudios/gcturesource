// Light / Dark / System theme.
// Loaded in the <head> of every page so the right colours show before the page paints (no white flash).
// The choice is saved on this device only (localStorage key "gcru_theme": light, dark or system).
(function () {
  var KEY = 'gcru_theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : 'system';
    } catch (e) { return 'system'; }
  }

  function resolve(pref) {
    if (pref === 'system') return mq && mq.matches ? 'dark' : 'light';
    return pref;
  }

  function apply(pref) {
    var t = resolve(pref);
    document.documentElement.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0e1320' : '#0b4fc4');
  }

  window.gcTheme = {
    get: saved,
    set: function (pref) {
      try {
        if (pref === 'system') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, pref);
      } catch (e) { /* private mode: still works for this visit */ }
      apply(pref);
    }
  };

  apply(saved());

  // "System" follows the phone/computer live (e.g. when it switches to dark at sunset)
  var onChange = function () { if (saved() === 'system') apply('system'); };
  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
})();
