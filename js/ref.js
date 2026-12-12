// Remembers which manager's link (?ref=name) brought a visitor, and counts each device once.
// Needs config.js to be loaded first.
(function () {
  try {
    var fromUrl = (new URLSearchParams(window.location.search).get('ref') || '').toLowerCase();

    // first link wins: a later link does not replace the first one
    if (/^[a-z0-9_-]{2,30}$/.test(fromUrl) && !localStorage.getItem('gcru_ref')) {
      localStorage.setItem('gcru_ref', fromUrl);
    }

    var ref = localStorage.getItem('gcru_ref');
    if (!ref) return;
    if (localStorage.getItem('gcru_counted') === ref) return; // already counted on this device

    var vid = localStorage.getItem('gcru_vid');
    if (!vid) {
      vid = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
      localStorage.setItem('gcru_vid', vid);
    }

    fetch(SUPABASE_URL + '/rest/v1/rpc/track_visit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + SUPABASE_KEY
      },
      body: JSON.stringify({ p_code: ref, p_visitor: vid })
    }).then(function (r) {
      if (r.ok) localStorage.setItem('gcru_counted', ref);
    }).catch(function () {});
  } catch (e) { /* never break the site because of tracking */ }
})();
