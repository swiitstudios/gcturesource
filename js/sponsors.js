// Sponsor spots: banner (Slides, Past Questions), cards inside the list, and the About page.
// Needs js/config.js. Nothing shows when no sponsor is booked, and a failure here never breaks the page.
(function () {
  var live = [];
  var cards = [];
  var seen = {};

  function call(fn, body) {
    return fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      keepalive: true
    });
  }

  // one view per sponsor per visit, counted only when it is really on screen
  function counted(id) {
    if (seen[id]) return true;
    try { return sessionStorage.getItem('gcru_sp_' + id) === '1'; } catch (e) { return false; }
  }
  var watcher = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) return;
      watcher.unobserve(en.target);
      var id = Number(en.target.dataset.sponsor);
      if (counted(id)) return;
      seen[id] = true;
      try { sessionStorage.setItem('gcru_sp_' + id, '1'); } catch (e) { /* ignore */ }
      call('sponsor_hit', { p_id: id }).catch(function () {});
    });
  }, { threshold: 0.5 }) : null;

  function make(s) {
    var a = document.createElement('a');
    a.className = 'sponsor sponsor-' + s.spot;
    a.href = s.link;
    a.target = '_blank';
    a.rel = 'sponsored noopener';
    a.dataset.sponsor = s.id;
    var img = document.createElement('img');
    img.src = fileUrl(s.image_path);
    img.alt = s.name;
    img.onerror = function () { a.remove(); };
    var tag = document.createElement('span');
    tag.className = 'sponsor-tag';
    tag.textContent = 'Sponsored';
    a.appendChild(img);
    a.appendChild(tag);
    a.addEventListener('click', function () { call('sponsor_hit', { p_id: s.id, p_tap: true }).catch(function () {}); });
    if (watcher) watcher.observe(a);
    return a;
  }

  function of(spot) { return live.filter(function (s) { return s.spot === spot; }); }

  function shuffle(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  // Up to 2 cards in the list. app.js calls this every time it redraws.
  window.placeSponsors = function () {
    var grid = document.getElementById('resource-grid');
    if (!grid || !cards.length) return;
    var items = Array.prototype.filter.call(grid.children, function (el) {
      return el.matches('.course-group, .resource-card');
    });
    if (!items.length) return;
    var after = grid.classList.contains('course-list') ? [3, 9] : [6, 15];
    cards.forEach(function (s, i) {
      if (i && items.length <= after[0]) return;   // a short list gets one card only
      var spot = items[Math.min(after[i], items.length) - 1];
      spot.parentNode.insertBefore(make(s), spot.nextSibling);
    });
  };

  function start() {
    var banner = document.getElementById('sponsor-banner');
    var list = of('banner');
    if (banner && list.length) {
      // banner sponsors take turns, one per visit to the page
      var turn = Math.floor(Math.random() * list.length);
      try {
        turn = Number(localStorage.getItem('gcru_sp_turn') || turn);
        localStorage.setItem('gcru_sp_turn', String(turn + 1));
      } catch (e) { /* ignore */ }
      banner.appendChild(make(list[turn % list.length]));
    }
    var strip = document.getElementById('sponsor-about');
    if (strip) of('about').slice(0, 2).forEach(function (s) { strip.appendChild(make(s)); });

    cards = shuffle(of('card')).slice(0, 2);
    // redraw only if the list is already on screen (otherwise app.js places them when it draws)
    var grid = document.getElementById('resource-grid');
    if (grid && grid.querySelector('.course-group, .resource-card')) window.render();
  }

  call('live_sponsors').then(function (r) { return r.ok ? r.json() : []; }).then(function (rows) {
    live = Array.isArray(rows) ? rows.filter(function (s) { return /^https:\/\//i.test(s.link); }) : [];
    start();
  }).catch(function () { /* no sponsors, no problem */ });
})();
