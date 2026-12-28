-- Admins: add/remove admins from the website, and "my activity" for each admin.
--
-- How to run (ONE time only): Supabase > SQL Editor > New query > paste all of this > Run.
-- Safe to run more than once. Run it BEFORE uploading the new admin.html.
--
-- It does not change your existing approval rules, trash, edit history or admin log.

do $$
declare missing text;
begin
  select string_agg(t, ', ') into missing
  from unnest(array['resources', 'admins', 'admin_log']) as t
  where to_regclass('public.' || t) is null;
  if missing is not null then
    raise exception 'These tables were not found: %. Nothing was changed. Tell Claude.', missing;
  end if;
end $$;

-- 1. Remember who uploaded what, so an admin still sees an upload after it is rejected or deleted.
create table if not exists public.upload_owners (
  resource_id  bigint primary key,
  uploader_id  uuid not null,
  course_code  text,
  course_title text,
  kind         text,
  created_at   timestamptz not null default now()
);
alter table public.upload_owners enable row level security;  -- no policies: only the functions below read it

create or replace function public.remember_upload_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.uploader_id is not null then
    insert into public.upload_owners (resource_id, uploader_id, course_code, course_title, kind, created_at)
    values (new.id, new.uploader_id, new.course_code, new.course_title, new.kind, coalesce(new.created_at, now()))
    on conflict (resource_id) do update
      set course_code = excluded.course_code, course_title = excluded.course_title, kind = excluded.kind;
  end if;
  return null;
exception when others then
  return null;  -- never block an upload because of this list
end $$;

drop trigger if exists remember_upload_owner on public.resources;
create trigger remember_upload_owner after insert or update on public.resources
  for each row execute function public.remember_upload_owner();

insert into public.upload_owners (resource_id, uploader_id, course_code, course_title, kind, created_at)
select id, uploader_id, course_code, course_title, kind, coalesce(created_at, now())
from public.resources where uploader_id is not null
on conflict (resource_id) do nothing;

-- 2. History of admins being added and removed (also catches changes made in Supabase itself).
create table if not exists public.admin_changes (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  action       text not null,
  target_email text,
  by_email     text
);
alter table public.admin_changes enable row level security;

create or replace function public.log_admin_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
begin
  if tg_op = 'INSERT' then v_user := new.user_id; else v_user := old.user_id; end if;
  insert into public.admin_changes (action, target_email, by_email)
  values (
    case when tg_op = 'INSERT' then 'added' else 'removed' end,
    (select email from auth.users where id = v_user),
    (select email from auth.users where id = auth.uid())
  );
  return null;
end $$;

drop trigger if exists log_admin_change on public.admins;
create trigger log_admin_change after insert or delete on public.admins
  for each row execute function public.log_admin_change();

-- 3. What THIS admin did, and what happened to THIS admin's uploads. Read only.
create or replace function public.my_activity()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_me    uuid := auth.uid();
  v_email text;
  v_done  jsonb;
  v_up    jsonb;
begin
  if not exists (select 1 from public.admins where user_id = v_me) then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  select lower(email) into v_email from auth.users where id = v_me;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into v_done
  from (
    select l.action, l.course_code, l.course_title, l.kind, l.details, l.uploader_name, l.created_at
    from public.admin_log l
    where lower(l.admin_email) = v_email
    order by l.created_at desc
    limit 500
  ) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into v_up
  from (
    select coalesce(r.course_code, o.course_code)   as course_code,
           coalesce(r.course_title, o.course_title) as course_title,
           coalesce(r.kind, o.kind)                 as kind,
           o.created_at,
           case when r.id is null then 'gone' when r.approved then 'live' else 'waiting' end as status,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'action', l.action, 'by', l.admin_email, 'details', l.details, 'at', l.created_at)
                     order by l.created_at desc), '[]'::jsonb)
              from public.admin_log l where l.resource_id = o.resource_id) as history
    from public.upload_owners o
    left join public.resources r on r.id = o.resource_id
    where o.uploader_id = v_me
    order by o.created_at desc
    limit 300
  ) x;

  return jsonb_build_object('done', v_done, 'uploads', v_up);
end $$;

-- 4. Super admin only: list, add and remove admins.
create or replace function public.require_super()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.admins where user_id = auth.uid() and role = 'super') then
    raise exception 'Only the super admin can do this.' using errcode = '42501';
  end if;
end $$;

create or replace function public.admins_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb; h jsonb;
begin
  perform public.require_super();

  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', a.user_id, 'email', u.email, 'role', a.role::text, 'is_me', a.user_id = auth.uid())
           order by (a.role::text = 'super') desc nulls last, u.email), '[]'::jsonb)
  into v
  from public.admins a left join auth.users u on u.id = a.user_id;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc), '[]'::jsonb) into h
  from (select * from public.admin_changes order by created_at desc, id desc limit 200) x;

  return jsonb_build_object('admins', v, 'changes', h);
end $$;

create or replace function public.admin_add(p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_user  uuid;
  v_email text;
  v_cols  text := 'user_id';
  v_vals  text := '$1';
  v_role  text;
begin
  perform public.require_super();

  select id, email into v_user, v_email from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if v_user is null then
    raise exception 'No account with that email yet. Ask them to sign in on the website with Google once, then add them.';
  end if;
  if exists (select 1 from public.admins where user_id = v_user) then
    raise exception 'That person is already an admin.';
  end if;

  -- give the new admin the same kind of role your other normal admins have
  select role::text into v_role from public.admins where role::text is distinct from 'super' limit 1;
  if not found then
    select case when column_default is null then 'admin' end into v_role
    from information_schema.columns
    where table_schema = 'public' and table_name = 'admins' and column_name = 'role';
  end if;
  if v_role is not null then
    v_cols := v_cols || ', role';
    v_vals := v_vals || ', ' || quote_literal(v_role);
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'admins' and column_name = 'email') then
    v_cols := v_cols || ', email';
    v_vals := v_vals || ', $2';
    execute format('insert into public.admins (%s) values (%s)', v_cols, v_vals) using v_user, v_email;
  else
    execute format('insert into public.admins (%s) values (%s)', v_cols, v_vals) using v_user;
  end if;
end $$;

create or replace function public.admin_remove(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_super();
  if p_user = auth.uid() then
    raise exception 'You cannot remove yourself.';
  end if;
  if exists (select 1 from public.admins where user_id = p_user and role::text = 'super') then
    raise exception 'A super admin cannot be removed from the website.';
  end if;
  delete from public.admins where user_id = p_user;
end $$;

revoke all on function public.my_activity(), public.require_super(), public.admins_overview(),
  public.admin_add(text), public.admin_remove(uuid) from public, anon;
grant execute on function public.my_activity(), public.admins_overview(),
  public.admin_add(text), public.admin_remove(uuid) to authenticated;

select 'admins ready' as status;

-- 5. Feedback and take-down requests from the website. Every admin sees them.
create table if not exists public.site_feedback (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  visitor        text not null,
  kind           text not null,
  message        text not null,
  contact        text,
  resource_id    bigint,
  resource_label text,
  done_at        timestamptz,
  done_by        text
);
alter table public.site_feedback enable row level security;  -- only the functions below

create or replace function public.send_feedback(
  p_visitor text, p_kind text, p_message text, p_resource_id bigint default null, p_contact text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_kind is null or p_kind not in ('takedown', 'wrong', 'problem', 'idea', 'other')
     or length(coalesce(trim(p_message), '')) < 5 or length(coalesce(p_visitor, '')) not between 8 and 64 then
    raise exception 'Please write a short message.';
  end if;
  -- stop spam: 5 an hour per visitor, 200 a day in total
  if (select count(*) from public.site_feedback where visitor = p_visitor and created_at > now() - interval '1 hour') >= 5
     or (select count(*) from public.site_feedback where created_at > now() - interval '1 day') >= 200 then
    raise exception 'Too many reports.';
  end if;
  insert into public.site_feedback (visitor, kind, message, contact, resource_id, resource_label)
  values (p_visitor, p_kind, left(trim(p_message), 1000), nullif(left(trim(p_contact), 100), ''), p_resource_id,
          (select course_code || ' - ' || course_title from public.resources where id = p_resource_id and approved));
end $$;

create or replace function public.feedback_list()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by (x.done_at is not null), x.created_at desc), '[]'::jsonb)
          from (select id, created_at, kind, message, contact, resource_id, resource_label, done_at, done_by
                from public.site_feedback
                order by (done_at is not null), created_at desc limit 200) x);
end $$;

create or replace function public.feedback_done(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.admins where user_id = auth.uid()) then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  update public.site_feedback set done_at = now(), done_by = (select email from auth.users where id = auth.uid())
  where id = p_id and done_at is null;
end $$;

revoke all on function public.send_feedback(text, text, text, bigint, text), public.feedback_list(), public.feedback_done(bigint) from public, anon;
grant execute on function public.send_feedback(text, text, text, bigint, text) to anon, authenticated;
grant execute on function public.feedback_list(), public.feedback_done(bigint) to authenticated;

select 'feedback ready' as status;
