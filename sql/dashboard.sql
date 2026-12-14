-- Dashboard: event log + numbers for the super admin dashboard.
--
-- How to run: Supabase dashboard > SQL Editor > New query > paste all of this > Run.
-- Safe to run more than once. Run it BEFORE uploading the new website files.
--
-- What it adds:
--   1. site_events ........ a small private table that records anonymous activity
--                           (page view, search, view, download, upload steps).
--                           It stores NO names, emails or IP addresses. Visitors are a random code
--                           kept in their own browser.
--   2. track_event() ...... how the website adds a row to that table. Checked and rate limited.
--   3. dashboard_stats() .. returns every number the dashboard shows. ONLY the super admin
--                           can run it; anyone else gets "not allowed".
--   4. purge_old_events() . optional clean-up, so the table never grows forever.


-- Step 0: safety check. Stops with a message if something we rely on is missing.
do $$
declare
  missing text;
begin
  select string_agg(t, ', ') into missing
  from unnest(array['resources', 'departments', 'admins', 'admin_log', 'profiles']) as t
  where to_regclass('public.' || t) is null;
  if missing is not null then
    raise exception 'These tables were not found: %. Nothing was changed. Tell Claude.', missing;
  end if;
end $$;


-- Step 1: the event log. Row Level Security is on with no policies, so the website
-- cannot read or change it directly. Only the functions below can.
create table if not exists public.site_events (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  visitor     text not null,
  event       text not null,
  path        text,
  resource_id bigint,
  q           text,
  n           integer,
  ref_host    text,
  device      text,
  ref_code    text
);
alter table public.site_events enable row level security;

create index if not exists site_events_created_idx  on public.site_events (created_at);
create index if not exists site_events_event_idx    on public.site_events (event, created_at);
create index if not exists site_events_resource_idx on public.site_events (resource_id) where resource_id is not null;
create index if not exists site_events_visitor_idx  on public.site_events (visitor, created_at);


-- Step 2: how the website records an event. Anyone may call it, so it is strict:
-- only known event names, trimmed text, and at most 200 events per visitor per hour.
create or replace function public.track_event(
  p_visitor     text,
  p_event       text,
  p_path        text    default null,
  p_resource_id bigint  default null,
  p_q           text    default null,
  p_n           integer default null,
  p_ref_host    text    default null,
  p_device      text    default null,
  p_ref_code    text    default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_event is null or p_event not in
     ('page_view', 'search', 'filter', 'view_file', 'download', 'upload_start', 'upload_done', 'signin_start') then
    return;
  end if;
  if p_visitor is null or length(p_visitor) < 8 or length(p_visitor) > 64 then
    return;
  end if;

  -- Rate limit: ignore a visitor who is sending far too many events.
  if (select count(*) from public.site_events
      where visitor = p_visitor and created_at > now() - interval '1 hour') >= 200 then
    return;
  end if;

  insert into public.site_events (visitor, event, path, resource_id, q, n, ref_host, device, ref_code)
  values (
    p_visitor,
    p_event,
    left(p_path, 100),
    p_resource_id,
    left(lower(trim(p_q)), 100),
    case when p_n between 0 and 100000 then p_n end,
    left(lower(p_ref_host), 80),
    case when p_device in ('mobile', 'tablet', 'desktop') then p_device end,
    case when p_ref_code ~ '^[a-z0-9_-]{2,30}$' then p_ref_code end
  );
end;
$$;

revoke all on function public.track_event(text, text, text, bigint, text, integer, text, text, text) from public;
grant execute on function public.track_event(text, text, text, bigint, text, integer, text, text, text) to anon, authenticated;


-- Step 3: every number on the dashboard, in one call. Super admin only.
-- p_days = how many days to look back (7, 30, 90, 365). 0 means "all time".
create or replace function public.dashboard_stats(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_to      timestamptz := now();
  v_all     boolean := coalesce(p_days, 0) <= 0;
  v_days    integer := least(coalesce(p_days, 30), 3650);
  v_from    timestamptz;
  v_prev    timestamptz;
  v_bucket  text;
  v_first   timestamptz;

  v_kpi     jsonb;
  v_series  jsonb;
  v_out     jsonb;
  v_tmp     jsonb;
begin
  if not exists (select 1 from public.admins where user_id = auth.uid() and role = 'super') then
    raise exception 'Only the super admin can see the dashboard.' using errcode = '42501';
  end if;

  -- ----- time window -----
  if v_all then
    select least(
             coalesce((select min(created_at) from public.resources), v_to),
             coalesce((select min(created_at) from public.site_events), v_to))
      into v_first;
    v_from := least(v_first, v_to - interval '7 days');
    v_prev := null;
  else
    v_from := v_to - make_interval(days => v_days);
    v_prev := v_from - make_interval(days => v_days);
  end if;
  v_bucket := case when v_to - v_from > interval '92 days' then 'week' else 'day' end;

  -- ----- headline numbers: this period vs the one before -----
  select jsonb_build_object(
    'visitors',    jsonb_build_object(
        'cur',  count(distinct visitor) filter (where event = 'page_view' and created_at >= v_from),
        'prev', count(distinct visitor) filter (where event = 'page_view' and created_at >= v_prev and created_at < v_from)),
    'page_views',  jsonb_build_object(
        'cur',  count(*) filter (where event = 'page_view' and created_at >= v_from),
        'prev', count(*) filter (where event = 'page_view' and created_at >= v_prev and created_at < v_from)),
    'downloads',   jsonb_build_object(
        'cur',  count(*) filter (where event = 'download' and created_at >= v_from),
        'prev', count(*) filter (where event = 'download' and created_at >= v_prev and created_at < v_from)),
    'views',       jsonb_build_object(
        'cur',  count(*) filter (where event = 'view_file' and created_at >= v_from),
        'prev', count(*) filter (where event = 'view_file' and created_at >= v_prev and created_at < v_from)),
    'searches',    jsonb_build_object(
        'cur',  count(*) filter (where event = 'search' and created_at >= v_from),
        'prev', count(*) filter (where event = 'search' and created_at >= v_prev and created_at < v_from)),
    'empty_searches', jsonb_build_object(
        'cur',  count(*) filter (where event = 'search' and n = 0 and created_at >= v_from),
        'prev', count(*) filter (where event = 'search' and n = 0 and created_at >= v_prev and created_at < v_from))
  )
  into v_kpi
  from public.site_events
  where created_at >= coalesce(v_prev, v_from);

  select v_kpi || jsonb_build_object(
    'uploads', jsonb_build_object(
        'cur',  count(*) filter (where created_at >= v_from),
        'prev', count(*) filter (where created_at >= v_prev and created_at < v_from))
  ) into v_kpi
  from public.resources
  where created_at >= coalesce(v_prev, v_from);

  select v_kpi || jsonb_build_object(
    'approvals', jsonb_build_object(
        'cur',  count(*) filter (where created_at >= v_from),
        'prev', count(*) filter (where created_at >= v_prev and created_at < v_from))
  ) into v_kpi
  from public.admin_log
  where action = 'approved' and created_at >= coalesce(v_prev, v_from);

  -- profiles.created_at is read in a way that does not fail if that column does not exist
  select v_kpi || jsonb_build_object(
    'signups', jsonb_build_object(
        'cur',  count(*) filter (where (to_jsonb(p) ->> 'created_at')::timestamptz >= v_from),
        'prev', count(*) filter (where (to_jsonb(p) ->> 'created_at')::timestamptz >= v_prev
                                   and (to_jsonb(p) ->> 'created_at')::timestamptz < v_from))
  ) into v_kpi
  from public.profiles p;

  -- ----- one point per day (or per week for long ranges) -----
  select coalesce(jsonb_agg(jsonb_build_object(
           't',          to_char(b.t, 'YYYY-MM-DD'),
           'visitors',   coalesce(e.visitors, 0),
           'page_views', coalesce(e.page_views, 0),
           'downloads',  coalesce(e.downloads, 0),
           'views',      coalesce(e.views, 0),
           'searches',   coalesce(e.searches, 0),
           'uploads',    coalesce(u.n, 0),
           'signups',    coalesce(s.n, 0)
         ) order by b.t), '[]'::jsonb)
  into v_series
  from generate_series(date_trunc(v_bucket, v_from), date_trunc(v_bucket, v_to), ('1 ' || v_bucket)::interval) as b(t)
  left join (
    select date_trunc(v_bucket, created_at) as t,
           count(distinct visitor) filter (where event = 'page_view') as visitors,
           count(*) filter (where event = 'page_view') as page_views,
           count(*) filter (where event = 'download')  as downloads,
           count(*) filter (where event = 'view_file') as views,
           count(*) filter (where event = 'search')    as searches
    from public.site_events where created_at >= v_from group by 1
  ) e on e.t = b.t
  left join (
    select date_trunc(v_bucket, created_at) as t, count(*) as n
    from public.resources where created_at >= v_from group by 1
  ) u on u.t = b.t
  left join (
    select date_trunc(v_bucket, (to_jsonb(p) ->> 'created_at')::timestamptz) as t, count(*) as n
    from public.profiles p
    where (to_jsonb(p) ->> 'created_at')::timestamptz >= v_from group by 1
  ) s on s.t = b.t;

  v_out := jsonb_build_object(
    'generated_at', v_to,
    'days',         case when v_all then 0 else v_days end,
    'from',         v_from,
    'bucket',       v_bucket,
    'events_since', (select min(created_at) from public.site_events),
    'kpi',          v_kpi,
    'series',       v_series
  );

  -- ----- the library: what exists, and how it is doing -----
  select jsonb_build_object(
    'approved',         count(*) filter (where approved),
    'pending',          count(*) filter (where not approved),
    'slides',           count(*) filter (where approved and kind = 'slides'),
    'past_questions',   count(*) filter (where approved and kind = 'past_question'),
    'downloads_total',  coalesce(sum(coalesce(downloads_count, 0)) filter (where approved), 0),
    'storage_bytes',    coalesce(sum(file_size), 0),
    'never_downloaded', count(*) filter (where approved and coalesce(downloads_count, 0) = 0),
    'pdf_approved',     count(*) filter (where approved and lower(file_path) like '%.pdf'),
    'pdf_watermarked',  count(*) filter (where approved and lower(file_path) like '%.pdf' and watermarked),
    'contributors',     count(distinct uploader_id) filter (where approved)
  ) into v_tmp
  from public.resources;
  v_out := v_out || jsonb_build_object('library', v_tmp);

  select jsonb_build_object(
    'total',    count(*),
    'referred', count(*) filter (where nullif(to_jsonb(p) ->> 'referred_by', '') is not null)
  ) into v_tmp
  from public.profiles p;
  v_out := v_out || jsonb_build_object('accounts', v_tmp);

  -- ----- most downloaded / viewed in this period (from the event log) -----
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select r.id, r.course_code, r.course_title, r.kind, r.level, r.exam_year,
           d.name as department,
           count(*) filter (where e.event = 'download') as downloads,
           count(*) filter (where e.event = 'view_file') as views
    from public.site_events e
    join public.resources r on r.id = e.resource_id
    left join public.departments d on d.id = r.department_id
    where e.created_at >= v_from and e.event in ('download', 'view_file')
    group by r.id, r.course_code, r.course_title, r.kind, r.level, r.exam_year, d.name
    order by count(*) filter (where e.event = 'download') desc,
             count(*) filter (where e.event = 'view_file') desc
    limit 10
  ) x;
  v_out := v_out || jsonb_build_object('top_period', v_tmp);

  -- all-time most downloaded (uses the old counter, so it works from day one)
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select r.id, r.course_code, r.course_title, r.kind, r.level, r.exam_year,
           d.name as department, coalesce(r.downloads_count, 0) as downloads
    from public.resources r
    left join public.departments d on d.id = r.department_id
    where r.approved and coalesce(r.downloads_count, 0) > 0
    order by r.downloads_count desc, r.created_at
    limit 10
  ) x;
  v_out := v_out || jsonb_build_object('top_all_time', v_tmp);

  -- approved files that nobody has ever downloaded (oldest first)
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select r.id, r.course_code, r.course_title, r.kind, r.level, d.name as department,
           floor(extract(epoch from (v_to - r.created_at)) / 86400)::int as days_old
    from public.resources r
    left join public.departments d on d.id = r.department_id
    where r.approved and coalesce(r.downloads_count, 0) = 0
    order by r.created_at
    limit 10
  ) x;
  v_out := v_out || jsonb_build_object('never_downloaded', v_tmp);

  -- ----- coverage: which departments / levels / file types have what -----
  select coalesce(jsonb_agg(x order by x.resources desc, x.name), '[]'::jsonb) into v_tmp
  from (
    select d.name, d.faculty,
           count(r.id) filter (where r.approved)     as resources,
           count(r.id) filter (where not r.approved) as pending,
           coalesce(sum(coalesce(r.downloads_count, 0)) filter (where r.approved), 0) as downloads,
           (select count(*) from public.site_events e
              join public.resources r2 on r2.id = e.resource_id
              where r2.department_id = d.id and e.event = 'download' and e.created_at >= v_from) as period_downloads
    from public.departments d
    left join public.resources r on r.department_id = d.id
    group by d.id, d.name, d.faculty
  ) x;
  v_out := v_out || jsonb_build_object('by_department', v_tmp);

  select coalesce(jsonb_agg(x order by x.level), '[]'::jsonb) into v_tmp
  from (
    select level::text as level,
           count(*) as resources,
           coalesce(sum(coalesce(downloads_count, 0)), 0) as downloads
    from public.resources where approved group by level
  ) x;
  v_out := v_out || jsonb_build_object('by_level', v_tmp);

  select coalesce(jsonb_agg(x order by x.resources desc), '[]'::jsonb) into v_tmp
  from (
    select coalesce(lower(substring(file_path from '\.([A-Za-z0-9]+)$')), 'unknown') as ext,
           count(*) as resources,
           coalesce(sum(coalesce(downloads_count, 0)), 0) as downloads
    from public.resources where approved group by 1
  ) x;
  v_out := v_out || jsonb_build_object('by_filetype', v_tmp);

  select coalesce(jsonb_agg(x order by x.exam_year desc), '[]'::jsonb) into v_tmp
  from (
    select exam_year, count(*) as papers
    from public.resources
    where approved and kind = 'past_question' and exam_year is not null
    group by exam_year
  ) x;
  v_out := v_out || jsonb_build_object('by_exam_year', v_tmp);

  -- ----- what students search for -----
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select q, count(*) as searches, round(avg(n))::int as avg_results
    from public.site_events
    where event = 'search' and created_at >= v_from and q is not null
    group by q order by count(*) desc, q limit 15
  ) x;
  v_out := v_out || jsonb_build_object('top_searches', v_tmp);

  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select q, count(*) as searches
    from public.site_events
    where event = 'search' and n = 0 and created_at >= v_from and q is not null
    group by q order by count(*) desc, q limit 15
  ) x;
  v_out := v_out || jsonb_build_object('empty_searches', v_tmp);

  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select q, count(*) as uses
    from public.site_events
    where event = 'filter' and created_at >= v_from and q is not null
    group by q order by count(*) desc, q limit 12
  ) x;
  v_out := v_out || jsonb_build_object('filters', v_tmp);

  -- ----- who visits and from where -----
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select coalesce(path, '/') as path, count(*) as views, count(distinct visitor) as visitors
    from public.site_events
    where event = 'page_view' and created_at >= v_from
    group by 1 order by count(*) desc limit 8
  ) x;
  v_out := v_out || jsonb_build_object('pages', v_tmp);

  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select coalesce(ref_host, 'direct / unknown') as source, count(distinct visitor) as visitors
    from public.site_events
    where event = 'page_view' and created_at >= v_from
    group by 1 order by count(distinct visitor) desc limit 10
  ) x;
  v_out := v_out || jsonb_build_object('sources', v_tmp);

  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select coalesce(device, 'unknown') as device, count(distinct visitor) as visitors
    from public.site_events
    where event = 'page_view' and created_at >= v_from
    group by 1 order by count(distinct visitor) desc
  ) x;
  v_out := v_out || jsonb_build_object('devices', v_tmp);

  -- new vs returning: a returning visitor was already seen before this period started
  select jsonb_build_object(
           'total',     count(*),
           'returning', count(*) filter (where exists (
                           select 1 from public.site_events o
                           where o.visitor = c.visitor and o.created_at < v_from)))
  into v_tmp
  from (select distinct visitor from public.site_events
        where event = 'page_view' and created_at >= v_from) c;
  v_out := v_out || jsonb_build_object('visitor_mix', v_tmp);

  -- ----- uploads and approvals -----
  select jsonb_build_object(
    'started',   count(*) filter (where event = 'upload_start'),
    'completed', count(*) filter (where event = 'upload_done'),
    'signin',    count(*) filter (where event = 'signin_start')
  ) into v_tmp
  from public.site_events
  where created_at >= v_from and event in ('upload_start', 'upload_done', 'signin_start');
  v_out := v_out || jsonb_build_object('upload_funnel', v_tmp);

  select jsonb_build_object(
    'pending',        count(*) filter (where not approved),
    'oldest_pending', min(created_at) filter (where not approved),
    'rejected',       (select count(*) from public.admin_log
                         where action = 'rejected' and created_at >= v_from),
    'median_hours',   (select round((percentile_cont(0.5) within group (
                                 order by extract(epoch from (l.created_at - r2.created_at)) / 3600))::numeric, 1)
                         from public.admin_log l
                         join public.resources r2 on r2.id = l.resource_id
                         where l.action = 'approved' and l.created_at >= v_from)
  ) into v_tmp
  from public.resources;
  v_out := v_out || jsonb_build_object('pipeline', v_tmp);

  select coalesce(jsonb_agg(x order by x.approved desc, x.admin), '[]'::jsonb) into v_tmp
  from (
    select coalesce(l.admin_email, 'unknown') as admin,
           count(*) filter (where l.action = 'approved') as approved,
           count(*) filter (where l.action = 'rejected') as rejected,
           count(*) filter (where l.action = 'deleted')  as deleted,
           count(*) filter (where l.action = 'edited')   as edited,
           round((percentile_cont(0.5) within group (
                    order by extract(epoch from (l.created_at - r2.created_at)) / 3600)
                  filter (where l.action = 'approved'))::numeric, 1) as median_hours,
           max(l.created_at) as last_action
    from public.admin_log l
    left join public.resources r2 on r2.id = l.resource_id
    where l.created_at >= v_from
    group by 1
  ) x;
  v_out := v_out || jsonb_build_object('admins', v_tmp);

  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select coalesce(max(r.uploader_name), 'Unknown') as name,
           count(*) as uploads,
           coalesce(sum(coalesce(r.downloads_count, 0)), 0) as downloads,
           max(r.created_at) as last_upload
    from public.resources r
    where r.approved and r.uploader_id is not null
    group by r.uploader_id
    order by count(*) desc, coalesce(sum(coalesce(r.downloads_count, 0)), 0) desc
    limit 10
  ) x;
  v_out := v_out || jsonb_build_object('contributors', v_tmp);

  return v_out;
end;
$$;

revoke all on function public.dashboard_stats(integer) from public;
grant execute on function public.dashboard_stats(integer) to authenticated;


-- Step 4 (optional): delete old events so the table stays small.
-- Nobody can call this from the website. To use it, run in the SQL Editor:
--     select public.purge_old_events(400);      -- keeps the last 400 days
create or replace function public.purge_old_events(p_keep_days integer default 400)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  n bigint;
begin
  delete from public.site_events where created_at < now() - make_interval(days => greatest(p_keep_days, 30));
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.purge_old_events(integer) from public;


-- Step 5: confirmation. You should see: site_events ready | 0 events so far
select 'site_events ready' as status, count(*) || ' events so far' as detail from public.site_events;
