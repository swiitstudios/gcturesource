-- AI tutor logging + dashboard numbers.
--
-- How to run: Supabase dashboard > SQL Editor > New query > paste all of this > Run.
-- Safe to run more than once. Run sql/dashboard.sql FIRST (this file uses its site_events table).
--
-- What it adds:
--   1. log_tutor() ....... how the tutor Worker records a question. Only a signed-in student can
--                          call it, so nobody can fill the log with fake rows. It stores a random
--                          code for the student (not their name, email or IP address) and the
--                          question text (cut to 100 characters, and skipped if it contains a long
--                          number such as an index number).
--   2. tutor_stats() ..... the numbers for the "AI tutor" part of the dashboard. Super admin only.

do $$
begin
  if to_regclass('public.site_events') is null then
    raise exception 'site_events was not found. Run sql/dashboard.sql first. Nothing was changed.';
  end if;
end $$;


create or replace function public.log_tutor(
  p_event text,
  p_q     text    default null,
  p_links integer default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v text;
begin
  if auth.uid() is null then return; end if;
  if p_event is null or p_event not in ('tutor_ask', 'tutor_fail') then return; end if;

  -- a stable random-looking code for this student: counts students without knowing who they are
  v := 'u-' || left(md5(auth.uid()::text), 16);

  -- at most 100 logged events per student per hour
  if (select count(*) from public.site_events
      where visitor = v and event in ('tutor_ask', 'tutor_fail')
        and created_at > now() - interval '1 hour') >= 100 then
    return;
  end if;

  insert into public.site_events (visitor, event, path, q, n)
  values (
    v,
    p_event,
    '/tutor',
    case when p_event = 'tutor_ask' and p_q !~ '[0-9]{6,}' then left(lower(trim(p_q)), 100) end,
    case when p_links between 0 and 100 then p_links end
  );
end;
$$;

revoke all on function public.log_tutor(text, text, integer) from public;
grant execute on function public.log_tutor(text, text, integer) to authenticated;


-- Numbers for the dashboard. p_days: 7, 30, 90, 365, or 0 for all time.
create or replace function public.tutor_stats(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_to     timestamptz := now();
  v_all    boolean := coalesce(p_days, 0) <= 0;
  v_days   integer := least(coalesce(p_days, 30), 3650);
  v_from   timestamptz;
  v_prev   timestamptz;
  v_bucket text;
  v_kpi    jsonb;
  v_series jsonb;
  v_out    jsonb;
  v_tmp    jsonb;
begin
  if not exists (select 1 from public.admins where user_id = auth.uid() and role = 'super') then
    raise exception 'Only the super admin can see the dashboard.' using errcode = '42501';
  end if;

  if v_all then
    v_from := least(
      coalesce((select min(created_at) from public.site_events where event in ('tutor_ask', 'tutor_fail')), v_to),
      v_to - interval '7 days');
    v_prev := null;
  else
    v_from := v_to - make_interval(days => v_days);
    v_prev := v_from - make_interval(days => v_days);
  end if;
  v_bucket := case when v_to - v_from > interval '92 days' then 'week' else 'day' end;

  select jsonb_build_object(
    'asks', jsonb_build_object(
        'cur',  count(*) filter (where event = 'tutor_ask' and created_at >= v_from),
        'prev', count(*) filter (where event = 'tutor_ask' and created_at >= v_prev and created_at < v_from)),
    'students', jsonb_build_object(
        'cur',  count(distinct visitor) filter (where event = 'tutor_ask' and created_at >= v_from),
        'prev', count(distinct visitor) filter (where event = 'tutor_ask' and created_at >= v_prev and created_at < v_from)),
    'with_files', jsonb_build_object(
        'cur',  count(*) filter (where event = 'tutor_ask' and n > 0 and created_at >= v_from),
        'prev', count(*) filter (where event = 'tutor_ask' and n > 0 and created_at >= v_prev and created_at < v_from)),
    'no_files', jsonb_build_object(
        'cur',  count(*) filter (where event = 'tutor_ask' and coalesce(n, 0) = 0 and created_at >= v_from),
        'prev', count(*) filter (where event = 'tutor_ask' and coalesce(n, 0) = 0 and created_at >= v_prev and created_at < v_from)),
    'failed', jsonb_build_object(
        'cur',  count(*) filter (where event = 'tutor_fail' and created_at >= v_from),
        'prev', count(*) filter (where event = 'tutor_fail' and created_at >= v_prev and created_at < v_from)),
    'budget_hits', jsonb_build_object(
        'cur',  count(*) filter (where event = 'tutor_fail' and n = 1 and created_at >= v_from),
        'prev', count(*) filter (where event = 'tutor_fail' and n = 1 and created_at >= v_prev and created_at < v_from))
  )
  into v_kpi
  from public.site_events
  where event in ('tutor_ask', 'tutor_fail') and created_at >= coalesce(v_prev, v_from);

  select coalesce(jsonb_agg(jsonb_build_object(
           't',        to_char(b.t, 'YYYY-MM-DD'),
           'asks',     coalesce(e.asks, 0),
           'students', coalesce(e.students, 0),
           'failed',   coalesce(e.failed, 0)
         ) order by b.t), '[]'::jsonb)
  into v_series
  from generate_series(date_trunc(v_bucket, v_from), date_trunc(v_bucket, v_to), ('1 ' || v_bucket)::interval) as b(t)
  left join (
    select date_trunc(v_bucket, created_at) as t,
           count(*) filter (where event = 'tutor_ask') as asks,
           count(distinct visitor) filter (where event = 'tutor_ask') as students,
           count(*) filter (where event = 'tutor_fail') as failed
    from public.site_events
    where event in ('tutor_ask', 'tutor_fail') and created_at >= v_from
    group by 1
  ) e on e.t = b.t;

  v_out := jsonb_build_object(
    'generated_at', v_to,
    'days',         case when v_all then 0 else v_days end,
    'bucket',       v_bucket,
    'first_event',  (select min(created_at) from public.site_events where event in ('tutor_ask', 'tutor_fail')),
    'kpi',          v_kpi,
    'series',       v_series
  );

  -- what students ask most
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select q, count(*) as asks, round(avg(coalesce(n, 0)))::int as avg_files
    from public.site_events
    where event = 'tutor_ask' and created_at >= v_from and q is not null
    group by q order by count(*) desc, q limit 15
  ) x;
  v_out := v_out || jsonb_build_object('top_questions', v_tmp);

  -- questions where the tutor found no file in the library: the best list of what to upload next
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_tmp
  from (
    select q, count(*) as asks
    from public.site_events
    where event = 'tutor_ask' and coalesce(n, 0) = 0 and created_at >= v_from and q is not null
    group by q order by count(*) desc, max(created_at) desc limit 20
  ) x;
  v_out := v_out || jsonb_build_object('no_file_questions', v_tmp);

  -- how many questions each student asked (light, medium, heavy users)
  select jsonb_build_object(
           'one',   count(*) filter (where c = 1),
           'few',   count(*) filter (where c between 2 and 9),
           'many',  count(*) filter (where c >= 10))
  into v_tmp
  from (select visitor, count(*) as c from public.site_events
        where event = 'tutor_ask' and created_at >= v_from group by visitor) s;
  v_out := v_out || jsonb_build_object('usage_mix', v_tmp);

  return v_out;
end;
$$;

revoke all on function public.tutor_stats(integer) from public;
grant execute on function public.tutor_stats(integer) to authenticated;

select 'tutor logging ready' as status,
       (select count(*) from public.site_events where event in ('tutor_ask', 'tutor_fail')) || ' tutor events so far' as detail;
