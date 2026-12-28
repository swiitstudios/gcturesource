// "Report" on each file, and a "Report a problem" link in the footer. Goes to the admins' Feedback tab.
// Needs js/config.js. No sign-in needed.
(function () {
  var style = document.createElement('style');
  style.textContent =
    '#fb-modal textarea,#fb-modal select,#fb-modal input{width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--text);font:inherit;font-size:16px}' +
    '#fb-modal textarea{min-height:110px;resize:vertical}' +
    '.fb-link{background:none;border:0;padding:4px;font:inherit;color:var(--muted);text-decoration:underline;cursor:pointer}' +
    '.card-actions .fb-link{margin-left:auto;font-size:.82rem}';
  document.head.appendChild(style);

  var modal = document.createElement('div');
  modal.className = 'modal';
  modal.id = 'fb-modal';
  modal.innerHTML =
    '<form class="modal-box">' +
    '<h2 id="fb-title"></h2>' +
    '<p id="fb-file"></p>' +
    '<label for="fb-kind">What is it about?</label><select id="fb-kind"></select>' +
    '<label for="fb-text">Tell us what is wrong</label><textarea id="fb-text" required minlength="5" maxlength="1000"></textarea>' +
    '<label for="fb-contact">WhatsApp or email, if you want a reply (optional, admins see it)</label><input id="fb-contact" maxlength="100">' +
    '<p id="fb-note" role="status"></p>' +
    '<div class="card-actions"><button type="button" class="btn btn-light" id="fb-cancel">Cancel</button>' +
    '<button type="submit" class="btn" id="fb-send">Send</button></div>' +
    '</form>';
  document.body.appendChild(modal);

  var $ = function (id) { return document.getElementById(id); };
  var fileId = null;

  function options(list) {
    $('fb-kind').innerHTML = list.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('');
  }

  // resourceId given = report that file; nothing = general feedback
  window.openReport = function (resourceId, name) {
    fileId = resourceId || null;
    modal.querySelector('form').reset();
    $('fb-title').textContent = fileId ? 'Report this file' : 'Report a problem';
    $('fb-file').textContent = name || '';
    options(fileId
      ? [['takedown', 'Please take it down'], ['wrong', 'Wrong or broken file'], ['other', 'Something else']]
      : [['problem', 'Something is not working'], ['takedown', 'Please take something down'], ['idea', 'Suggestion'], ['other', 'Something else']]);
    $('fb-note').textContent = '';
    $('fb-send').disabled = false;
    modal.classList.add('open');
  };

  function close() { modal.classList.remove('open'); }
  $('fb-cancel').addEventListener('click', close);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });

  function visitor() {
    try {
      var v = localStorage.getItem('gcru_vid');
      if (!v) { v = Date.now().toString(36) + Math.random().toString(36).slice(2, 12); localStorage.setItem('gcru_vid', v); }
      return v;
    } catch (e) { return 'no-storage-visitor'; }
  }

  modal.querySelector('form').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('fb-send').disabled = true;
    $('fb-note').textContent = 'Sending...';
    try {
      var res = await fetch(SUPABASE_URL + '/rest/v1/rpc/send_feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY },
        body: JSON.stringify({
          p_visitor: visitor(), p_kind: $('fb-kind').value, p_message: $('fb-text').value,
          p_resource_id: fileId, p_contact: $('fb-contact').value
        })
      });
      if (!res.ok) throw new Error((await res.json().catch(function () { return {}; })).message || '');
      $('fb-note').textContent = 'Sent. Thank you, an admin will look at it.';
      setTimeout(close, 1800);
    } catch (err) {
      console.error(err);
      $('fb-note').textContent = /too many/i.test(err.message) ? 'Too many reports for now. Please try later.' : 'Could not send. Please try again.';
      $('fb-send').disabled = false;
    }
  });

  var footer = document.querySelector('.site-footer');
  if (footer) {
    var p = document.createElement('p');
    p.innerHTML = '<button type="button" class="fb-link">Report a problem</button>';
    p.firstChild.addEventListener('click', function () { window.openReport(); });
    footer.appendChild(p);
  }
})();
