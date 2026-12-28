-- v0.2.8 (website): preset avatars. Each member picks an animal + colour (no image uploads, so nothing to moderate).

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  -- "<animal>:<colour>", e.g. "fox:coral". The site maps known keys to an emoji and colour; unknown keys show the default.
  avatar text not null default 'puzzle:coral' check (avatar ~ '^[a-z]{2,12}:[a-z]{2,12}$'),
  updated_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
revoke insert, update, delete on public.profiles from anon;

drop policy if exists "profiles are public" on public.profiles;
drop policy if exists "own profile: insert" on public.profiles;
drop policy if exists "own profile: update" on public.profiles;
drop policy if exists "own profile: delete" on public.profiles;
create policy "profiles are public" on public.profiles
  for select to anon, authenticated using (true);
create policy "own profile: insert" on public.profiles
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own profile: update" on public.profiles
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own profile: delete" on public.profiles
  for delete to authenticated using (user_id = (select auth.uid()));

-- Leaderboard now also carries each member's avatar (new column added at the end).
drop view if exists public.leaderboard;
create view public.leaderboard with (security_invoker = true) as
  select s.user_id,
         (array_agg(s.name order by s.created_at desc))[1] as name,
         sum(s.points)::int as points,
         count(*)::int as days_solved,
         max(s.created_at) as last_scored,
         max(p.avatar) as avatar
  from public.scores s
  left join public.profiles p on p.user_id = s.user_id
  where s.user_id is not null
  group by s.user_id;
grant select on public.leaderboard to anon, authenticated;
