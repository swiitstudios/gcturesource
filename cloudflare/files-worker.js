// GCTU Resource - file storage Worker (Cloudflare R2)
// Needs ONE binding: R2 bucket, variable name  BUCKET
// Deleted files are MOVED to trash/ inside the bucket. Only super admins can see, restore or erase them.

const SUPABASE_URL = 'https://ywogjagxqfimjpfomyaf.supabase.co';
const SUPABASE_KEY = 'sb_publishable_6fTD9BGa9k9jxXVxeRn-Cg_CKYWhoue';
const MAX_BYTES = 25 * 1024 * 1024;

const TYPES = {
  pdf: 'application/pdf',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png'
};
const KEY_RULE = /^[0-9]{10,}-[A-Za-z0-9._-]+\.(pdf|pptx?|jpe?g|png)$/i;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type'
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' }
  });

const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(name) || [])[1]?.toLowerCase() || '';

// ----- Supabase helpers -----
async function getUser(request) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const r = await fetch(SUPABASE_URL + '/auth/v1/user', {
    headers: { Authorization: 'Bearer ' + token, apikey: SUPABASE_KEY }
  });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? { id: u.id, token } : null;
}

async function isAdmin(user) {
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/admins?select=user_id&user_id=eq.${user.id}`,
    { headers: { Authorization: 'Bearer ' + user.token, apikey: SUPABASE_KEY } }
  );
  if (!r.ok) return false;
  const rows = await r.json();
  return Array.isArray(rows) && rows.length > 0;
}

async function isSuper(user) {
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/admins?select=user_id&role=eq.super&user_id=eq.${user.id}`,
    { headers: { Authorization: 'Bearer ' + user.token, apikey: SUPABASE_KEY } }
  );
  if (!r.ok) return false;
  const rows = await r.json();
  return Array.isArray(rows) && rows.length > 0;
}

// a normal file name: not one of the special folders
const plainKey = (k) => !!k && !k.startsWith('trash/') && !k.startsWith('wm/') && !k.includes('..');

// move one object to another key; returns true if it existed
async function moveObject(env, from, to, extra) {
  const obj = await env.BUCKET.get(from);
  if (!obj) return false;
  await env.BUCKET.put(to, obj.body, Object.assign({ httpMetadata: obj.httpMetadata }, extra || {}));
  await env.BUCKET.delete(from);
  return true;
}

// ----- Public library search (read-only, approved files only) -----
// Used by other apps (e.g. Lectura) so students can pick a slide without having the file.
async function librarySearch(url) {
  const clean = (v, n) => (v || '').replace(/[^\p{L}\p{N} _.\-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const q = clean(url.searchParams.get('q'), 60);
  const dept = (url.searchParams.get('dept') || '').trim().slice(0, 80);
  const level = url.searchParams.get('level') || '';
  const kind = url.searchParams.get('kind') === 'past_question' ? 'past_question' : 'slides';
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '20', 10) || 20, 1), 30);
  const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);

  const filters = {
    select: 'id,course_code,course_title,level,file_path,file_size,kind,exam_year,semester,exam_type,departments!inner(name)',
    approved: 'eq.true',
    kind: 'eq.' + kind,
    file_path: 'not.ilike.*.ppt', // old .ppt files can't be read by Lectura
    order: 'created_at.desc',
    limit: String(limit + 1), // one extra row tells us if there is a next page
    offset: String(offset)
  };
  if (q) filters.or = `(course_code.ilike.*${q}*,course_title.ilike.*${q}*)`;
  if (dept) filters['departments.name'] = 'eq.' + dept;
  if (['100', '200', '300', '400'].includes(level)) filters.level = 'eq.' + level;

  const qs = Object.entries(filters).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const r = await fetch(`${SUPABASE_URL}/rest/v1/resources?${qs}`, {
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }
  });
  if (!r.ok) return json({ error: 'Library unavailable.' }, 502);

  const rows = await r.json();
  const items = rows.slice(0, limit).map((x) => {
    const ext = extOf(x.file_path);
    return {
      id: x.id,
      courseCode: x.course_code,
      title: x.course_title,
      department: (x.departments && x.departments.name) || '',
      level: x.level,
      kind: x.kind,
      year: x.exam_year,
      semester: x.semester,
      examType: x.exam_type,
      fileType: ext,
      fileSize: x.file_size,
      fileName: `${x.course_code} - ${x.course_title}.${ext}`.replace(/[\\/:*?"<>|]/g, ''),
      fileUrl: `${url.origin}/f/${encodeURIComponent(x.file_path)}`
    };
  });

  return new Response(JSON.stringify({ items, hasMore: rows.length > limit }), {
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' }
  });
}

async function libraryDepartments() {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/departments?select=name&order=name`, {
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }
  });
  if (!r.ok) return json({ error: 'Library unavailable.' }, 502);
  const rows = await r.json();
  return new Response(JSON.stringify({ departments: rows.map((d) => d.name) }), {
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' }
  });
}

const isServer = (request, env) =>
  !!env.WM_SECRET && request.headers.get('X-Secret') === env.WM_SECRET;

// ----- Worker -----
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    // GET /f/<key>[?download=<filename>]  -> serve a file
    if (path.startsWith('/f/') && request.method === 'GET') {
      const key = decodeURIComponent(path.slice(3));
      // trashed files: super admin only (the admin page fetches them with the sign-in token)
      if (key.startsWith('trash/')) {
        const u = await getUser(request);
        if (!u || !(await isSuper(u))) return json({ error: 'Not found.' }, 404);
        const t = await env.BUCKET.get(key);
        if (!t) return json({ error: 'Not found.' }, 404);
        return new Response(t.body, { headers: { ...CORS, 'Content-Type': TYPES[extOf(key)] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
      }
      // PDFs: serve the watermarked copy if there is one, otherwise the original
      let obj = null;
      if (extOf(key) === 'pdf' && !key.startsWith('wm/')) obj = await env.BUCKET.get('wm/' + key);
      if (!obj) obj = await env.BUCKET.get(key);

      if (!obj) {
        // Safety net: file not copied yet -> fall back to the old Supabase copy
        const old = `${SUPABASE_URL}/storage/v1/object/public/resources/${encodeURIComponent(key)}`;
        const dl = url.searchParams.get('download');
        return Response.redirect(dl ? old + '?download=' + encodeURIComponent(dl) : old, 302);
      }

      const headers = new Headers(CORS);
      headers.set('Content-Type', TYPES[extOf(key)] || 'application/octet-stream');
      headers.set('Content-Length', obj.size);
      headers.set('Cache-Control', 'public, max-age=86400');
      headers.set('ETag', obj.httpEtag);

      const dl = url.searchParams.get('download');
      if (dl) {
        const ascii = dl.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
        headers.set('Content-Disposition',
          `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(dl)}`);
      } else {
        headers.set('Content-Disposition', 'inline');
      }
      return new Response(obj.body, { headers });
    }

    // GET /library, /library/departments  -> public, read-only (approved files only)
    if (path === '/library' && request.method === 'GET') return librarySearch(url);
    if (path === '/library/departments' && request.method === 'GET') return libraryDepartments();

    // GET /orig/<key>  -> the untouched original (used by the watermark function only)
    if (path.startsWith('/orig/') && request.method === 'GET') {
      if (!isServer(request, env)) return json({ error: 'Not allowed.' }, 403);
      const obj = await env.BUCKET.get(decodeURIComponent(path.slice(6)));
      if (!obj) return json({ error: 'Not found.' }, 404);
      return new Response(obj.body, { headers: { 'Content-Type': 'application/octet-stream' } });
    }

    // PUT /wm/<key>  -> save the watermarked copy (used by the watermark function only)
    if (path.startsWith('/wm/') && request.method === 'PUT') {
      if (!isServer(request, env)) return json({ error: 'Not allowed.' }, 403);
      const key = decodeURIComponent(path.slice(4));
      if (!KEY_RULE.test(key) || extOf(key) !== 'pdf') return json({ error: 'PDF only.' }, 400);
      const data = await request.arrayBuffer();
      if (!data.byteLength || data.byteLength > MAX_BYTES) return json({ error: 'Bad size.' }, 400);
      await env.BUCKET.put('wm/' + key, data, { httpMetadata: { contentType: 'application/pdf' } });
      return json({ ok: true });
    }

    // PUT /upload/<key>  -> signed-in users only
    if (path.startsWith('/upload/') && request.method === 'PUT') {
      const user = await getUser(request);
      if (!user) return json({ error: 'Please sign in.' }, 401);

      const key = decodeURIComponent(path.slice(8));
      if (!KEY_RULE.test(key)) return json({ error: 'Only PDF, PowerPoint or image files.' }, 400);

      const size = parseInt(request.headers.get('Content-Length') || '0', 10);
      if (!size) return json({ error: 'Empty file.' }, 400);
      if (size > MAX_BYTES) return json({ error: 'File too large (max 25MB).' }, 413);

      if (await env.BUCKET.head(key)) return json({ error: 'File already exists.' }, 409);

      await env.BUCKET.put(key, request.body, {
        httpMetadata: { contentType: TYPES[extOf(key)] }
      });
      return json({ ok: true, key });
    }

    // DELETE /f/<key>  -> admins only. The file (and its watermarked copy) is MOVED to the trash, not erased.
    if (path.startsWith('/f/') && request.method === 'DELETE') {
      const user = await getUser(request);
      if (!user || !(await isAdmin(user))) return json({ error: 'Admins only.' }, 403);
      const delKey = decodeURIComponent(path.slice(3));
      if (!plainKey(delKey)) return json({ error: 'Bad file name.' }, 400);
      const meta = { customMetadata: { deletedBy: user.id, deletedAt: new Date().toISOString() } };
      const a = await moveObject(env, delKey, 'trash/' + delKey, meta);
      const b = await moveObject(env, 'wm/' + delKey, 'trash/wm/' + delKey, meta);
      return json({ ok: true, missing: !a && !b });
    }

    // POST /restore/<key>  -> super admin only. Moves a file (and its watermarked copy) back out of the trash.
    if (path.startsWith('/restore/') && request.method === 'POST') {
      const user = await getUser(request);
      if (!user || !(await isSuper(user))) return json({ error: 'Only the super admin can restore.' }, 403);
      const key = decodeURIComponent(path.slice(9));
      if (!plainKey(key)) return json({ error: 'Bad file name.' }, 400);
      if (await env.BUCKET.head(key)) return json({ error: 'A file with this name is already live.' }, 409);
      const a = await moveObject(env, 'trash/' + key, key);
      const b = await moveObject(env, 'trash/wm/' + key, 'wm/' + key);
      return json({ ok: true, missing: !a && !b });
    }

    // DELETE /trash/<key>  -> super admin only. Erases a trashed file for good.
    if (path.startsWith('/trash/') && request.method === 'DELETE') {
      const user = await getUser(request);
      if (!user || !(await isSuper(user))) return json({ error: 'Only the super admin can empty the trash.' }, 403);
      const key = decodeURIComponent(path.slice(7));
      if (!plainKey(key)) return json({ error: 'Bad file name.' }, 400);
      await env.BUCKET.delete(['trash/' + key, 'trash/wm/' + key]);
      return json({ ok: true });
    }

    // GET /migrate?offset=0  -> admins only, copies old Supabase files into R2 (one batch)
    if (path === '/migrate' && request.method === 'GET') {
      const user = await getUser(request);
      if (!user || !(await isAdmin(user))) return json({ error: 'Admins only.' }, 403);

      const offset = parseInt(url.searchParams.get('offset') || '0', 10);
      const limit = 6;
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/resources?select=file_path&file_path=not.is.null&order=id&offset=${offset}&limit=${limit}`,
        { headers: { Authorization: 'Bearer ' + user.token, apikey: SUPABASE_KEY, Prefer: 'count=exact' } }
      );
      if (!r.ok) return json({ error: 'Could not read the list.' }, 500);
      const rows = await r.json();
      const total = parseInt((r.headers.get('content-range') || '').split('/')[1], 10) || 0;

      const copied = [], skipped = [], failed = [];
      for (const row of rows) {
        const key = row.file_path;
        try {
          if (await env.BUCKET.head(key)) { skipped.push(key); continue; }
          const src = await fetch(`${SUPABASE_URL}/storage/v1/object/public/resources/${encodeURIComponent(key)}`);
          if (!src.ok) { failed.push(key); continue; }
          await env.BUCKET.put(key, await src.arrayBuffer(), {
            httpMetadata: { contentType: TYPES[extOf(key)] || 'application/octet-stream' }
          });
          copied.push(key);
        } catch (e) {
          failed.push(key);
        }
      }
      return json({ offset, processed: rows.length, total, copied, skipped, failed });
    }

    return new Response('GCTU Resource files', { headers: CORS });
  }
};
