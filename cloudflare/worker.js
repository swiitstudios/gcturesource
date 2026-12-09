// GCTU Resource - file storage Worker (Cloudflare R2)
// Needs ONE binding: R2 bucket, variable name  BUCKET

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
  'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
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

// ----- Worker -----
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    // GET /f/<key>[?download=<filename>]  -> serve a file
    if (path.startsWith('/f/') && request.method === 'GET') {
      const key = decodeURIComponent(path.slice(3));
      const obj = await env.BUCKET.get(key);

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

    // DELETE /f/<key>  -> admins only
    if (path.startsWith('/f/') && request.method === 'DELETE') {
      const user = await getUser(request);
      if (!user || !(await isAdmin(user))) return json({ error: 'Admins only.' }, 403);
      await env.BUCKET.delete(decodeURIComponent(path.slice(3)));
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
