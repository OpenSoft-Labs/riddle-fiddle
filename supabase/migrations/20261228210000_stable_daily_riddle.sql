-- The daily riddle used to be "day number % number of approved riddles", so importing/approving riddles changed the answer
-- to "today's riddle" in the middle of the day. Now the first request of each UTC day picks the riddle and it is stored; later
-- requests (and riddle imports) never change it. Safe to re-run.
create table if not exists public.daily_riddles (
  day date primary key,
  riddle_id bigint not null references public.riddles(id) on delete cascade
);
alter table public.daily_riddles enable row level security;
revoke all on public.daily_riddles from anon, authenticated;
grant select on public.daily_riddles to anon, authenticated;
drop policy if exists "anyone can read the daily pick" on public.daily_riddles;
create policy "anyone can read the daily pick" on public.daily_riddles for select to anon, authenticated using (true);

-- Keep what members actually played on the days already served (from their saved progress).
insert into public.daily_riddles (day, riddle_id)
  select v.day, v.id from (values ('2026-12-26'::date, 114), ('2026-12-27'::date, 51), ('2026-12-28'::date, 107)) v(day, id)
  where exists (select 1 from public.riddles r where r.id = v.id)
on conflict (day) do nothing;

drop function if exists public.daily_riddle();
create function public.daily_riddle() returns setof public.riddles
language plpgsql security definer set search_path = '' as $$
declare d date := (now() at time zone 'utc')::date; rid bigint;
begin
  select riddle_id into rid from public.daily_riddles where day = d;
  if rid is null then
    insert into public.daily_riddles (day, riddle_id)
      select d, t.id
      from (select id, row_number() over (order by id) - 1 as idx, count(*) over () as n from public.riddles where approved) t
      where t.idx = (extract(epoch from d)::bigint / 86400) % t.n
    on conflict (day) do nothing;
    select riddle_id into rid from public.daily_riddles where day = d;
  end if;
  return query select * from public.riddles where id = rid and approved;
end $$;
revoke all on function public.daily_riddle() from public;
grant execute on function public.daily_riddle() to anon, authenticated;
