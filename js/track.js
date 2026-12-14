// Anonymous usage counting, for the super admin dashboard.
// Needs config.js to be loaded first.
//
// What it records: that a page was opened, what was searched, which file was viewed or downloaded.
// What it does NOT record: names, emails, index numbers or IP addresses.
// A visitor is just a random code kept in their own browser (the same code ref.js uses).
//
// It can never break the site: every step is wrapped, and the page works the same if it fails.
(function () {
  window.gcTrack = function () {};   // safe do-nothing until we know tracking is possible

  try {
    var ua = navigator.userAgent || '';
    if (navigator.webdriver || /bot|crawl|spider|slurp|headless|lighthouse|preview/i.test(ua)) return;

    // Random visitor code (shared with ref.js so a device is one visitor everywhere)
    var vid = null;
    try {
      vid = localStorage.getItem('gcru_vid');
      if (!vid) {
        vid = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
        localStorage.setItem('gcru_vid', vid);
      }
    } catch (e) { /* private mode: use a code that lasts for this page only */ }
    if (!vid) vid = 'tmp-' + String(Math.random()).slice(2) + Date.now();

    var w = window.innerWidth || 1024;
    var device = w < 600 ? 'mobile' : (w < 1024 ? 'tablet' : 'desktop');

    // Only the website name of where they came from (never the full address)
    var refHost = '';
    try {
      refHost = document.referrer ? new URL(document.referrer).hostname.replace(/^www\./, '') : '';
      if (refHost === location.hostname.replace(/^www\./, '')) refHost = '';
    } catch (e) { refHost = ''; }

    var refCode = '';
    try {
      refCode = (new URLSearchParams(location.search).get('ref') || localStorage.getItem('gcru_ref') || '').toLowerCase();
    } catch (e) { refCode = ''; }

    var path = location.pathname.replace(/index\.html$/, '') || '/';

    window.gcTrack = function (event, props) {
      try {
        props = props || {};
        fetch(SUPABASE_URL + '/rest/v1/rpc/track_event', {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_KEY,
            Authorization: 'Bearer ' + SUPABASE_KEY
          },
          body: JSON.stringify({
            p_visitor: vid,
            p_event: event,
            p_path: path,
            p_resource_id: props.resource_id == null ? null : Number(props.resource_id),
            p_q: props.q == null ? null : String(props.q),
            p_n: props.n == null ? null : Number(props.n),
            p_ref_host: event === 'page_view' && refHost ? refHost : null,
            p_device: device,
            p_ref_code: event === 'page_view' && refCode ? refCode : null
          })
        }).catch(function () {});
      } catch (e) { /* ignore */ }
    };

    gcTrack('page_view');
  } catch (e) { /* never break the site because of tracking */ }
})();
