-- Locked daily answers.
-- The answer of the riddle that is today's daily challenge must never reach a browser before the (UTC) day ends:
--   * riddles.answer is no longer readable through the public API (column-level privileges);
--   * today's riddle is served without its answer, answers are checked on the server, and multiple-choice options are built there;
--   * the Archive is served by archive_riddles(), which returns the answer as NULL (locked = true) for today's riddle and
--     unlocks it automatically when the server's UTC date changes. The client clock never matters;
--   * leaderboard points can only be posted after the server has verified a correct answer (daily_solves).
-- Existing riddles, answers, scores and progress are untouched.

-- ---------------------------------------------------------------- answer matching (same rules as progress.js matchAnswer)
create or replace function public.rf_normalize(t text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(
    trim(regexp_replace(regexp_replace(lower(coalesce(t, '')), '[^[:alnum:][:space:]]', '', 'g'), '\s+', ' ', 'g')),
    '^(a|an|the)\s+', '') $$;

create or replace function public.rf_edit_distance(a text, b text) returns integer
language plpgsql immutable set search_path = '' as $$
declare la int := char_length(a); lb int := char_length(b); prev int[]; cur int[]; i int; j int; cost int;
begin
  if a = b then return 0; end if;
  prev := array(select generate_series(0, lb));
  for i in 1..la loop
    cur := array_fill(0, array[lb + 1]);
    cur[1] := i;
    for j in 1..lb loop
      cost := case when substr(a, i, 1) = substr(b, j, 1) then 0 else 1 end;
      cur[j + 1] := least(prev[j + 1] + 1, cur[j] + 1, prev[j] + cost);
    end loop;
    prev := cur;
  end loop;
  return prev[lb + 1];
end $$;

create or replace function public.rf_leading_clause(ans text) returns text
language sql immutable set search_path = '' as $$
  select n from (select public.rf_normalize((regexp_split_to_array(coalesce(ans, ''),
           '[,;:.!?' || chr(8212) || chr(8211) || ']|\s-\s'))[1]) as n) s
  where char_length(n) >= 3 and n <> public.rf_normalize(ans) and n not in ('answer', 'because', 'well', 'so', 'ok', 'okay', 'hmm', 'um') $$;

-- 'exact' | 'typo' | 'close' | null
create or replace function public.rf_match(p_guess text, p_answer text) returns text
language plpgsql immutable set search_path = '' as $$
declare g text := public.rf_normalize(left(coalesce(p_guess, ''), 200)); a text := public.rf_normalize(p_answer);
        lead text; allowed int; words text[]; needle text[]; i int;
begin
  if g = '' or a = '' then return null; end if;
  if g = a then return 'exact'; end if;
  lead := public.rf_leading_clause(p_answer);
  if lead is not null then
    if g = lead then return 'exact'; end if;
    allowed := case when char_length(lead) <= 4 then 0 when char_length(lead) <= 7 then 1 else 2 end;
    if allowed > 0 and abs(char_length(g) - char_length(lead)) <= allowed and public.rf_edit_distance(g, lead) <= allowed then return 'typo'; end if;
  end if;
  allowed := case when char_length(a) <= 4 then 0 when char_length(a) <= 7 then 1 else 2 end;
  if allowed > 0 and abs(char_length(g) - char_length(a)) <= allowed and public.rf_edit_distance(g, a) <= allowed then return 'typo'; end if;
  if char_length(a) >= 4 then
    words := string_to_array(g, ' '); needle := string_to_array(a, ' ');
    if array_length(words, 1) <= array_length(needle, 1) + 5 then
      for i in 1..(coalesce(array_length(words, 1), 0) - array_length(needle, 1) + 1) loop
        if words[i:i + array_length(needle, 1) - 1] = needle then return 'close'; end if;
      end loop;
    end if;
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- the server decides which riddle is today's
create table if not exists public.daily_solves (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  riddle_id bigint not null,
  solved_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.daily_solves enable row level security;
revoke all on public.daily_solves from anon, authenticated;

create or replace function public.current_daily_id() returns bigint
language plpgsql security definer set search_path = '' as $$
declare d date := (now() at time zone 'utc')::date; rid bigint;
begin
  select riddle_id into rid from public.daily_riddles where day = d;
  if rid is null then
    insert into public.daily_riddles (day, riddle_id)
      select d, t.id from (select id, row_number() over (order by id) - 1 as idx, count(*) over () as n
                           from public.riddles where approved and not long_form) t
      where t.idx = (extract(epoch from d)::bigint / 86400) % t.n
    on conflict (day) do nothing;
    if not exists (select 1 from public.daily_riddles where day = d) then
      insert into public.daily_riddles (day, riddle_id)
        select d, t.id from (select id, row_number() over (order by id) - 1 as idx, count(*) over () as n
                             from public.riddles where approved) t
        where t.idx = (extract(epoch from d)::bigint / 86400) % t.n
      on conflict (day) do nothing;
    end if;
    select riddle_id into rid from public.daily_riddles where day = d;
  end if;
  return rid;
end $$;
revoke all on function public.current_daily_id() from public, anon, authenticated;

-- Today's riddle WITHOUT its answer.
drop function if exists public.daily_riddle();
create function public.daily_riddle()
returns table (id bigint, created_at timestamptz, question text, difficulty text, category text, source text, long_form boolean, mcq_answer boolean)
language sql security definer set search_path = '' as $$
  select r.id, r.created_at, r.question, r.difficulty, r.category, r.source, r.long_form, r.mcq_answer
  from public.riddles r where r.id = public.current_daily_id() and r.approved $$;
revoke all on function public.daily_riddle() from public;
grant execute on function public.daily_riddle() to anon, authenticated;

-- Four multiple-choice options for a long answer, built and ordered on the server (same options all day, no tell for the right one).
create or replace function public.daily_choices() returns text[]
language plpgsql security definer set search_path = '' as $$
declare rid bigint := public.current_daily_id(); ans text; seed text; opts text[];
begin
  select answer into ans from public.riddles where id = rid and approved and mcq_answer;
  if ans is null then return null; end if;
  seed := (now() at time zone 'utc')::date::text || ':' || rid;
  with pool as (
    select distinct on (public.rf_normalize(answer)) btrim(answer) as a
    from public.riddles
    where approved and id <> rid and public.rf_normalize(answer) <> '' and public.rf_normalize(answer) <> public.rf_normalize(ans)
    order by public.rf_normalize(answer), id),
  ranked as (
    select a from pool
    order by abs(char_length(a) - char_length(ans)) + case when (array_length(regexp_split_to_array(a, '\s+'), 1) >= 4 or char_length(a) >= 28) then 0 else 25 end,
             md5(seed || a)
    limit 8),
  picks as (select a from ranked order by md5(seed || 'p' || a) limit 3)
  select array_agg(x order by md5(seed || 'f' || x)) into opts from (select btrim(ans) as x union all select a from picks) t;
  if coalesce(array_length(opts, 1), 0) < 4 then return null; end if;
  return opts;
end $$;
revoke all on function public.daily_choices() from public;
grant execute on function public.daily_choices() to anon, authenticated;

-- Checks a guess on the server. p_mode = 'choice' (multiple choice: exact label only) or 'typed'.
-- The answer text is only returned together with a correct ('exact'/'close') or nearly correct ('typo') guess.
create or replace function public.check_daily_answer(p_guess text, p_mode text default 'typed') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rid bigint := public.current_daily_id(); ans text; res text; uid uuid := auth.uid();
begin
  select answer into ans from public.riddles where id = rid and approved;
  if ans is null then return jsonb_build_object('result', null); end if;
  res := public.rf_match(p_guess, ans);
  if p_mode = 'choice' and res is distinct from 'exact' then res := null; end if;
  if res in ('exact', 'close') and uid is not null and not public.is_restricted(uid) then
    insert into public.daily_solves (user_id, day, riddle_id) values (uid, (now() at time zone 'utc')::date, rid)
      on conflict (user_id, day) do nothing;
  end if;
  return jsonb_build_object('result', res, 'answer', case when res is not null then btrim(ans) end, 'riddle_id', rid);
end $$;
revoke all on function public.check_daily_answer(text, text) from public;
grant execute on function public.check_daily_answer(text, text) to anon, authenticated;

-- Confirming a "which word did you mean?" typo: counts as a solve when the chosen text is the real answer.
-- (Covered by check_daily_answer: the client sends the exact answer text it was shown.)

-- ---------------------------------------------------------------- the Archive
create or replace function public.archive_riddles(p_search text default null, p_difficulty text default null, p_type text default null,
                                                  p_limit integer default 60, p_offset integer default 0)
returns table (id bigint, question text, answer text, locked boolean, difficulty text, category text, source text, long_form boolean, mcq_answer boolean)
language plpgsql security definer set search_path = '' as $$
declare today_id bigint := public.current_daily_id(); term text := replace(replace(replace(coalesce(p_search, ''), '\', ''), '%', ''), '_', '');
begin
  return query
  select r.id, r.question, case when r.id = today_id then null else r.answer end, r.id = today_id,
         r.difficulty, r.category, r.source, r.long_form, r.mcq_answer
  from public.riddles r
  where r.approved
    and (term = '' or r.question ilike '%' || term || '%' or (r.id <> today_id and r.answer ilike '%' || term || '%'))
    and (coalesce(p_difficulty, '') not in ('easy', 'medium', 'hard') or r.difficulty = p_difficulty)
    and (p_type is null or p_type = ''
         or (p_type = 'standard' and not r.long_form)
         or (p_type = 'logic' and (r.long_form or r.category = 'logic'))
         or (p_type = 'mcq' and r.mcq_answer))
  order by r.id
  limit greatest(1, least(coalesce(p_limit, 60), 100)) offset greatest(0, coalesce(p_offset, 0));
end $$;
revoke all on function public.archive_riddles(text, text, text, integer, integer) from public;
grant execute on function public.archive_riddles(text, text, text, integer, integer) to anon, authenticated;

-- Staff still need answers to review and edit riddles.
create or replace function public.staff_riddles(p_pending boolean default false) returns setof public.riddles
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query select * from public.riddles r where (not p_pending or r.approved = false) order by r.id;
end $$;
revoke all on function public.staff_riddles(boolean) from public, anon;
grant execute on function public.staff_riddles(boolean) to authenticated;

-- ---------------------------------------------------------------- close the direct door: answers are not readable through the API
revoke select on public.riddles from anon, authenticated;
grant select (id, created_at, question, difficulty, category, approved, source, difficulty_source, long_form, mcq_answer,
              review_status, rejection_reason, reviewed_by, reviewed_at, submitted_by)
  on public.riddles to anon, authenticated;

-- ---------------------------------------------------------------- points only after a server-verified answer
create or replace function public.solved_today(p_riddle bigint) returns boolean
language sql security definer stable set search_path = '' as $$
  select exists (select 1 from public.daily_solves s
                 where s.user_id = auth.uid() and s.riddle_id = p_riddle and s.day = (now() at time zone 'utc')::date) $$;
revoke all on function public.solved_today(bigint) from public, anon;
grant execute on function public.solved_today(bigint) to authenticated;

drop policy if exists "members can add their own score" on public.scores;
create policy "members can add their own score" on public.scores for insert to authenticated
  with check (points >= 0 and points <= 100 and char_length(name) between 1 and 20 and user_id = (select auth.uid())
              and not public.is_restricted() and public.solved_today(riddle_id));
