-- Difficulty levels, sensible daily-challenge lengths, long-form puzzles. Backward compatible and safe to re-run.
--
-- What changes
--   * riddles gains: difficulty_source ('author' | 'auto' | 'admin'), long_form (question longer than the recommended
--     length for its difficulty) and mcq_answer (long answers are shown as multiple choice; same rule the page uses).
--   * difficulty_config holds the recommended maximum question length per difficulty (defaults 250 / 600 / 1500).
--   * Riddles whose difficulty is 'unknown' (all API imports) are classified ONCE by a documented heuristic and marked
--     difficulty_source = 'auto' so staff can review them. Riddles with an author/admin-set difficulty are never touched,
--     no question or answer text is changed or truncated, and nothing is deleted.
--   * The daily challenge picks only from riddles that are not long-form; long-form puzzles stay in the Archive
--     (filter "Logic puzzles"). The pick is still made once per UTC day and stored, so every user sees the same riddle.
--   * Server-side validation: new riddles can never store an invalid difficulty (check constraint) and 'unknown' is
--     classified on insert, so imports and community submissions always end up with a real level.

create table if not exists public.difficulty_config (
  difficulty text primary key check (difficulty in ('easy', 'medium', 'hard')),
  max_chars integer not null check (max_chars between 50 and 20000)
);
insert into public.difficulty_config (difficulty, max_chars) values ('easy', 250), ('medium', 600), ('hard', 1500)
  on conflict (difficulty) do nothing;
alter table public.difficulty_config enable row level security;
revoke all on public.difficulty_config from anon, authenticated;
grant select on public.difficulty_config to anon, authenticated;
grant update (max_chars) on public.difficulty_config to authenticated;
drop policy if exists "anyone can read limits" on public.difficulty_config;
drop policy if exists "admins can change limits" on public.difficulty_config;
create policy "anyone can read limits" on public.difficulty_config for select to anon, authenticated using (true);
create policy "admins can change limits" on public.difficulty_config for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

alter table public.riddles add column if not exists difficulty_source text not null default 'author';
alter table public.riddles drop constraint if exists riddles_difficulty_source_check;
alter table public.riddles add constraint riddles_difficulty_source_check check (difficulty_source in ('author', 'auto', 'admin'));
alter table public.riddles add column if not exists long_form boolean not null default false;
alter table public.riddles add column if not exists mcq_answer boolean generated always as (
  coalesce(array_length(regexp_split_to_array(btrim(answer), '\s+'), 1), 0) >= 4 or char_length(btrim(answer)) >= 28) stored;

create or replace function public.riddle_max_chars(d text) returns integer
language sql stable set search_path = '' as $$
  select coalesce((select max_chars from public.difficulty_config where difficulty = d),
                  (select max_chars from public.difficulty_config where difficulty = 'medium'), 600) $$;

-- Classification heuristic for riddles with no difficulty (documented in the README):
--   easy   = at most 3 sentences and at most 250 characters
--   medium = at most 6 sentences and at most 600 characters
--   hard   = anything longer
create or replace function public.classify_difficulty(q text) returns text
language sql immutable set search_path = '' as $$
  select case
    when sentences <= 3 and char_length(q) <= 250 then 'easy'
    when sentences <= 6 and char_length(q) <= 600 then 'medium'
    else 'hard' end
  from (select greatest(1, (select count(*) from regexp_matches(q, '[.!?]+(\s|$)', 'g'))) as sentences) s $$;

create or replace function public.riddles_prepare() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.difficulty = 'unknown' then
    new.difficulty := public.classify_difficulty(new.question);
    new.difficulty_source := 'auto';
  elsif tg_op = 'UPDATE' and new.difficulty is distinct from old.difficulty and new.difficulty_source = old.difficulty_source then
    new.difficulty_source := 'admin';            -- someone chose it by hand
  end if;
  new.long_form := char_length(new.question) > public.riddle_max_chars(new.difficulty);
  return new;
end $$;
drop trigger if exists riddles_prepare on public.riddles;
create trigger riddles_prepare before insert or update of question, difficulty on public.riddles
  for each row execute function public.riddles_prepare();

-- One-off, non-destructive backfill: only rows with no difficulty are classified; everything else just gets its flag.
update public.riddles set difficulty = public.classify_difficulty(question), difficulty_source = 'auto' where difficulty = 'unknown';
update public.riddles set long_form = char_length(question) > public.riddle_max_chars(difficulty)
  where long_form is distinct from (char_length(question) > public.riddle_max_chars(difficulty));

-- Staff can change a limit; every riddle's long-form flag follows.
create or replace function public.set_difficulty_limit(p_difficulty text, p_max integer) returns void
language plpgsql set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.difficulty_config set max_chars = p_max where difficulty = p_difficulty;
  if not found then raise exception 'unknown difficulty' using errcode = '22023'; end if;
  update public.riddles set long_form = char_length(question) > public.riddle_max_chars(difficulty);
end $$;
revoke all on function public.set_difficulty_limit(text, integer) from public, anon;
grant execute on function public.set_difficulty_limit(text, integer) to authenticated;

-- Daily pick: same rule as before (once per UTC day, stored, identical for everyone) but only from riddles that are enjoyable
-- to read; if nothing qualifies, fall back to all approved riddles.
drop function if exists public.daily_riddle();
create function public.daily_riddle() returns setof public.riddles
language plpgsql security definer set search_path = '' as $$
declare d date := (now() at time zone 'utc')::date; rid bigint;
begin
  select riddle_id into rid from public.daily_riddles where day = d;
  if rid is null then
    insert into public.daily_riddles (day, riddle_id)
      select d, t.id
      from (select id, row_number() over (order by id) - 1 as idx, count(*) over () as n
            from public.riddles where approved and not long_form) t
      where t.idx = (extract(epoch from d)::bigint / 86400) % t.n
    on conflict (day) do nothing;
    if not exists (select 1 from public.daily_riddles where day = d) then
      insert into public.daily_riddles (day, riddle_id)
        select d, t.id
        from (select id, row_number() over (order by id) - 1 as idx, count(*) over () as n from public.riddles where approved) t
        where t.idx = (extract(epoch from d)::bigint / 86400) % t.n
      on conflict (day) do nothing;
    end if;
    select riddle_id into rid from public.daily_riddles where day = d;
  end if;
  return query select * from public.riddles where id = rid and approved;
end $$;
revoke all on function public.daily_riddle() from public;
grant execute on function public.daily_riddle() to anon, authenticated;
