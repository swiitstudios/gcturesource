-- Sponsors: direct adverts on Slides, Past Questions and About. Never on the Learn page.
-- How to run: Supabase > SQL Editor > New query > paste all of this > Run. Safe to run more than once.

create table if not exists public.sponsors (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  name       text not null check (length(trim(name)) between 1 and 80),
  spot       text not null check (spot in ('banner', 'card', 'about')),
  image_path text not null,
  link       text not null check (link ~* '^https://[^\s"''<>]+$'),
  starts     date not null,
  ends       date not null,
  paused     boolean not null default false,
  views      bigint not null default 0,
  taps       bigint not null default 0,
  check (ends >= starts and ends <= starts + 400)
);
alter table public.sponsors enable row level security;

create or replace function public.sponsor_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid() and role = 'super');
$$;

-- only the super admin can see or change the table itself (names, dates, counts)
drop policy if exists sponsors_super on public.sponsors;
create policy sponsors_super on public.sponsors for all to authenticated
  using (public.sponsor_manager()) with check (public.sponsor_manager());
grant select, insert, update, delete on public.sponsors to authenticated;

-- limits on how many can run on the same day: 3 banners, 4 cards, 2 on About
create or replace function public.sponsor_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  cap integer := case new.spot when 'banner' then 3 when 'card' then 4 else 2 end;
  full_day date;
begin
  if new.paused then return new; end if;
  select d::date into full_day
    from generate_series(new.starts, new.ends, interval '1 day') d
   where (select count(*) from public.sponsors s
           where s.spot = new.spot and not s.paused and s.id is distinct from new.id
             and d::date between s.starts and s.ends) >= cap
   limit 1;
  if full_day is not null then
    raise exception 'sponsor spot full: % already has % sponsors on %', new.spot, cap, full_day;
  end if;
  return new;
end $$;

drop trigger if exists sponsor_limit on public.sponsors;
create trigger sponsor_limit before insert or update of spot, starts, ends, paused on public.sponsors
  for each row execute function public.sponsor_limit();

-- what the website may read: only adverts running today, and nothing private
create or replace function public.live_sponsors()
returns table (id bigint, name text, spot text, image_path text, link text)
language sql stable security definer set search_path = public as $$
  select s.id, s.name, s.spot, s.image_path, s.link from public.sponsors s
   where not s.paused and current_date between s.starts and s.ends
   order by s.id;
$$;

-- count a view or a tap on a running advert
create or replace function public.sponsor_hit(p_id bigint, p_tap boolean default false)
returns void language sql security definer set search_path = public as $$
  update public.sponsors
     set views = views + case when p_tap then 0 else 1 end,
         taps  = taps  + case when p_tap then 1 else 0 end
   where id = p_id and not paused and current_date between starts and ends;
$$;

revoke all on function public.live_sponsors() from public;
revoke all on function public.sponsor_hit(bigint, boolean) from public;
grant execute on function public.live_sponsors() to anon, authenticated;
grant execute on function public.sponsor_hit(bigint, boolean) to anon, authenticated;

select 'sponsors ready' as status;
