// The profile button in the header: sign in / sign out, and the Light / Dark / System choice.
// Needs js/theme.js. Uses Supabase sign-in when the page has it (the 404 page does not).
(function () {
  var ICONS = {
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>'
  };
  var GOOGLE = '<svg viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/><path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>';

  var host = document.getElementById('account');
  if (!host) return;

  // Safe defaults: if an old style.css is still cached, the menu stays hidden and icons stay small
  var safe = document.createElement('style');
  safe.textContent = '.account-menu{display:none}.account-menu.open{display:block;position:absolute;right:0;top:48px;width:290px;max-width:calc(100vw - 24px);background:#fff;border:1px solid #ccc;border-radius:12px;padding:14px;z-index:40}.account-btn svg,.account-menu svg{width:20px;height:20px}.account-btn{width:40px;height:40px;border-radius:50%;border:0;overflow:hidden}';
  document.head.insertBefore(safe, document.head.firstChild);

  var client = null;     // Supabase client, if this page has one
  var session = null;
  var btn, menu;

  function esc(t) {
    var d = document.createElement('div');
    d.textContent = t == null ? '' : t;
    return d.innerHTML;
  }

  function getClient() {
    if (client) return client;
    try {
      // app.js (when the page has it) already made one: reuse it so there is only one
      if (typeof db !== 'undefined' && db && db.auth) client = db;
      else if (window.supabase && typeof SUPABASE_URL !== 'undefined') client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    } catch (e) { client = null; }
    return client;
  }

  function who() {
    var u = session && session.user;
    var m = (u && u.user_metadata) || {};
    return {
      name: m.full_name || m.name || (u && u.email ? u.email.split('@')[0] : 'Signed in'),
      email: (u && u.email) || '',
      photo: m.avatar_url || m.picture || ''
    };
  }

  function themeButtons() {
    var cur = window.gcTheme ? window.gcTheme.get() : 'system';
    return ['light', 'dark', 'system'].map(function (k) {
      var label = k.charAt(0).toUpperCase() + k.slice(1);
      return '<button type="button" data-theme-pick="' + k + '" aria-pressed="' + (cur === k) + '">' + ICONS[k === 'light' ? 'sun' : k === 'dark' ? 'moon' : 'system'] + label + '</button>';
    }).join('');
  }

  function draw() {
    var canSign = !!getClient();
    var w = session ? who() : null;

    var top = '';
    if (w) {
      top = '<div class="account-who"><strong>' + esc(w.name) + '</strong><span>' + esc(w.email) + '</span></div>';
    } else if (canSign) {
      top = '<div class="account-who"><strong>You are not signed in</strong><span>Browsing and downloading is always free. Sign in only when you want to upload.</span></div>' +
        '<button type="button" class="google-btn" data-act="signin">' + GOOGLE + 'Continue with Google</button>';
    }

    menu.innerHTML = top +
      '<div class="menu-label">Appearance</div>' +
      '<div class="theme-switch" role="group" aria-label="Theme">' + themeButtons() + '</div>' +
      (w ? '<button type="button" class="signout-btn" data-act="signout">Sign out</button>' : '');

    if (w) {
      btn.className = 'account-btn signed-in';
      btn.setAttribute('aria-label', 'Account menu, signed in as ' + w.name);
      btn.innerHTML = '';
      var initial = (w.name || '?').trim().charAt(0).toUpperCase();
      if (w.photo) {
        var img = document.createElement('img');
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.onerror = function () { btn.textContent = initial; };
        img.src = w.photo;
        btn.appendChild(img);
      } else {
        btn.textContent = initial;
      }
    } else {
      btn.className = 'account-btn';
      btn.setAttribute('aria-label', 'Account menu');
      btn.innerHTML = ICONS.user;
    }
  }

  function setOpen(open) {
    menu.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  async function signIn() {
    var c = getClient();
    if (!c) return;
    try { if (window.gcTrack) window.gcTrack('signin_start'); } catch (e) { /* ignore */ }
    try { sessionStorage.setItem('afterLogin', 'none'); } catch (e) { /* ignore */ }
    var res = await c.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname }
    });
    if (res.error) { console.error(res.error); if (window.showToast) window.showToast('Could not start Google sign-in.'); }
  }

  async function signOut() {
    var c = getClient();
    if (!c) return;
    await c.auth.signOut();
    setOpen(false);
    if (window.showToast) window.showToast('Signed out.');
  }

  // Build the button + menu
  host.className = 'account';
  host.innerHTML = '<button type="button" class="account-btn" aria-haspopup="true" aria-expanded="false"></button><div class="account-menu" id="account-menu"></div>';
  btn = host.querySelector('.account-btn');
  menu = host.querySelector('.account-menu');
  btn.setAttribute('aria-controls', 'account-menu');

  btn.addEventListener('click', function (e) {
    e.stopPropagation();
    setOpen(!menu.classList.contains('open'));
  });
  menu.addEventListener('click', function (e) {
    e.stopPropagation();
    var t = e.target.closest('[data-theme-pick],[data-act]');
    if (!t) return;
    if (t.dataset.themePick) {
      window.gcTheme && window.gcTheme.set(t.dataset.themePick);
      draw();
    } else if (t.dataset.act === 'signin') signIn();
    else if (t.dataset.act === 'signout') signOut();
  });
  document.addEventListener('click', function () { setOpen(false); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && menu.classList.contains('open')) { setOpen(false); btn.focus(); }
  });

  draw();

  // Keep the button in step with who is signed in
  var c = getClient();
  if (c) {
    c.auth.getSession().then(function (r) { session = r.data.session; draw(); });
    c.auth.onAuthStateChange(function (ev, s) { session = s; draw(); });
  }
})();
