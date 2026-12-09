// These two values are safe to be public.
// Security comes from the Row Level Security rules in sql/schema.sql.
// NEVER put your database password or a secret/service_role key here.
const SUPABASE_URL = 'https://ywogjagxqfimjpfomyaf.supabase.co';
const SUPABASE_KEY = 'sb_publishable_6fTD9BGa9k9jxXVxeRn-Cg_CKYWhoue';

// ===== Cloudflare R2 file storage =====
// Paste YOUR Worker address here (no slash at the end), e.g.
// 'https://gcturesource-files.yourname.workers.dev'
const FILES_URL = 'https://gcturesource-files.sweet-studios.workers.dev';

function fileUrl(path, downloadName) {
  const base = FILES_URL + '/f/' + encodeURIComponent(path);
  return downloadName ? base + '?download=' + encodeURIComponent(downloadName) : base;
}
