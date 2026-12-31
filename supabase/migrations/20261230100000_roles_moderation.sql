-- Roles, moderation, appeals, reports and an append-only audit log. Safe to re-run. Nothing is deleted.
--
-- Trust model
--   * Roles live ONLY in public.staff_roles (never in the JWT or any client-writable place), so a changed role applies to the
--     very next request, even for an already signed-in session.
--   * Clients have no write access to staff_roles, moderation_actions, appeals decisions, audit_log or riddle review fields.
--     Every sensitive change goes through a SECURITY DEFINER function below that re-checks the caller (auth.uid()) itself.
--   * Restrictions (suspension / permanent ban) are checked in the database (RLS on every write table), using the server clock.
--   * The owner is set once, explicitly, by public.bootstrap_owner(<auth user id>) from the SQL editor. It cannot be granted,
--     changed or removed through the app.

-- ---------------------------------------------------------------- roles
create table if not exists public.staff_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'moderator')),
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now()
);
create unique index if not exists staff_roles_single_owner on public.staff_roles ((true)) where role = 'owner';
alter table public.staff_roles enable row level security;
revoke all on public.staff_roles from anon, authenticated;
grant select on public.staff_roles to authenticated;

-- Existing admins become admins (never owner automatically). The old `admins` table is left in place, unused.
insert into public.staff_roles (user_id, role) select user_id, 'admin' from public.admins on conflict (user_id) do nothing;

-- ---------------------------------------------------------------- moderation actions
create table if not exists public.moderation_actions (
  id uuid primary key default gen_random_uuid(),
  target_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('warning', 'suspension', 'ban')),
  reason_code text not null check (reason_code in ('spam', 'harassment', 'inappropriate_content', 'repeated_violations',
                                                   'cheating', 'abusive_submissions', 'other')),
  explanation text check (explanation is null or char_length(explanation) <= 500),
  internal_note text check (internal_note is null or char_length(internal_note) <= 1000),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  status text not null default 'active' check (status in ('active', 'reversed')),
  reversed_at timestamptz,
  reversed_by uuid references auth.users(id) on delete set null,
  check ((kind = 'suspension') = (expires_at is not null))
);
create index if not exists moderation_actions_target on public.moderation_actions (target_id, created_at desc);
alter table public.moderation_actions enable row level security;
revoke all on public.moderation_actions from anon, authenticated;
grant select on public.moderation_actions to authenticated;

-- ---------------------------------------------------------------- audit log (append-only)
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  actor_id uuid,
  target_id uuid,
  action text not null,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists audit_log_seq on public.audit_log (seq desc);
alter table public.audit_log enable row level security;
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;
create or replace function public.audit_log_immutable() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'the audit log is append-only' using errcode = '42501'; end $$;
drop trigger if exists audit_log_no_change on public.audit_log;
create trigger audit_log_no_change before update or delete on public.audit_log for each row execute function public.audit_log_immutable();
drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate before truncate on public.audit_log for each statement execute function public.audit_log_immutable();

create or replace function public.audit(p_actor uuid, p_target uuid, p_action text, p_meta jsonb default '{}') returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log (actor_id, target_id, action, metadata) values (p_actor, p_target, p_action, coalesce(p_meta, '{}')) $$;
revoke all on function public.audit(uuid, uuid, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------- who is who (server-side, evaluated per request)
create or replace function public.active_restriction(p_user uuid) returns public.moderation_actions
language sql security definer stable set search_path = '' as $$
  select m.* from public.moderation_actions m
  where m.target_id = p_user and m.kind in ('suspension', 'ban') and m.status = 'active'
    and (m.expires_at is null or m.expires_at > now())
  order by (m.kind = 'ban') desc, coalesce(m.expires_at, 'infinity'::timestamptz) desc limit 1 $$;

create or replace function public.is_restricted(p_user uuid default auth.uid()) returns boolean
language sql security definer stable set search_path = '' as $$
  select p_user is not null and exists (
    select 1 from public.moderation_actions m
    where m.target_id = p_user and m.kind in ('suspension', 'ban') and m.status = 'active'
      and (m.expires_at is null or m.expires_at > now())) $$;

-- Effective role: owner / admin / moderator / user; restricted accounts are plain users with no staff powers.
create or replace function public.role_of(p_user uuid default auth.uid()) returns text
language sql security definer stable set search_path = '' as $$
  select case when p_user is null then null
              when public.is_restricted(p_user) then 'user'
              else coalesce((select role from public.staff_roles where user_id = p_user), 'user') end $$;

create or replace function public.is_staff(p_user uuid default auth.uid()) returns boolean
language sql security definer stable set search_path = '' as $$ select public.role_of(p_user) in ('owner', 'admin', 'moderator') $$;
create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = '' as $$ select public.role_of(auth.uid()) in ('owner', 'admin') $$;
create or replace function public.my_role() returns text language sql stable set search_path = '' as $$ select public.role_of(auth.uid()) $$;

revoke all on function public.active_restriction(uuid), public.is_restricted(uuid), public.role_of(uuid), public.is_staff(uuid),
  public.is_admin(), public.my_role() from public, anon;
grant execute on function public.is_restricted(uuid), public.role_of(uuid), public.is_staff(uuid), public.is_admin(), public.my_role() to authenticated;
grant execute on function public.is_restricted(uuid) to anon;

drop policy if exists "staff read staff roles" on public.staff_roles;
create policy "staff read staff roles" on public.staff_roles for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());
drop policy if exists "staff read moderation actions" on public.moderation_actions;
create policy "staff read moderation actions" on public.moderation_actions for select to authenticated using (public.is_staff());
drop policy if exists "admins read the audit log" on public.audit_log;
create policy "admins read the audit log" on public.audit_log for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------- owner bootstrap (SQL editor / service role only)
create or replace function public.bootstrap_owner(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.staff_roles where role = 'owner') then raise exception 'an owner already exists'; end if;
  if not exists (select 1 from auth.users where id = p_user and email_confirmed_at is not null) then
    raise exception 'no verified account with that id'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (p_user, 'owner', null)
    on conflict (user_id) do update set role = 'owner', granted_by = null, granted_at = now();
  perform public.audit(null, p_user, 'owner_bootstrap', '{}');
end $$;
revoke all on function public.bootstrap_owner(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- role changes
create or replace function public.set_user_role(p_target uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); crole text := public.role_of(auth.uid()); trole text;
begin
  if crole not in ('owner', 'admin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role not in ('user', 'moderator', 'admin') then raise exception 'invalid role' using errcode = '22023'; end if;
  if p_target = caller then raise exception 'you cannot change your own role' using errcode = '42501'; end if;
  if not exists (select 1 from auth.users where id = p_target) then raise exception 'not found' using errcode = 'P0002'; end if;
  trole := coalesce((select role from public.staff_roles where user_id = p_target), 'user');
  if trole = 'owner' then raise exception 'the owner cannot be changed' using errcode = '42501'; end if;
  if crole = 'admin' and not (trole in ('user', 'moderator') and p_role in ('user', 'moderator')) then
    raise exception 'admins can only manage moderators' using errcode = '42501'; end if;
  if p_role = trole then return jsonb_build_object('from', trole, 'to', p_role, 'changed', false); end if;
  if p_role = 'user' then delete from public.staff_roles where user_id = p_target;
  else
    insert into public.staff_roles (user_id, role, granted_by) values (p_target, p_role, caller)
      on conflict (user_id) do update set role = excluded.role, granted_by = caller, granted_at = now();
  end if;
  perform public.audit(caller, p_target, 'role_change', jsonb_build_object('from', trole, 'to', p_role));
  return jsonb_build_object('from', trole, 'to', p_role, 'changed', true);
end $$;

-- ---------------------------------------------------------------- warnings, suspensions, bans
create or replace function public.moderate_user(p_target uuid, p_kind text, p_reason text, p_explanation text default null,
                                                p_note text default null, p_hours integer default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); crole text := public.role_of(auth.uid()); trole text; new_id uuid; exp timestamptz;
begin
  if crole not in ('owner', 'admin', 'moderator') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('warning', 'suspension', 'ban') then raise exception 'invalid action' using errcode = '22023'; end if;
  if p_target = caller then raise exception 'you cannot moderate yourself' using errcode = '42501'; end if;
  if not exists (select 1 from auth.users where id = p_target) then raise exception 'not found' using errcode = 'P0002'; end if;
  trole := coalesce((select role from public.staff_roles where user_id = p_target), 'user');
  if trole = 'owner' then raise exception 'the owner cannot be moderated' using errcode = '42501'; end if;
  if crole = 'moderator' and (trole <> 'user' or p_kind = 'ban') then raise exception 'forbidden' using errcode = '42501'; end if;
  if crole = 'admin' and trole not in ('user', 'moderator') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind = 'suspension' then
    if p_hours is null or p_hours < 1 or p_hours > (select case when crole = 'moderator' then 720 else 8760 end) then
      raise exception 'invalid duration' using errcode = '22023'; end if;
    exp := now() + make_interval(hours => p_hours);
  end if;
  insert into public.moderation_actions (target_id, actor_id, kind, reason_code, explanation, internal_note, expires_at)
    values (p_target, caller, p_kind, p_reason, nullif(trim(p_explanation), ''), nullif(trim(p_note), ''), exp) returning id into new_id;
  perform public.audit(caller, p_target, case p_kind when 'warning' then 'warning' when 'suspension' then 'suspension' else 'ban' end,
                       jsonb_build_object('action_id', new_id, 'reason', p_reason, 'expires_at', exp));
  return new_id;
end $$;

create or replace function public.lift_restriction(p_target uuid, p_note text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); crole text := public.role_of(auth.uid()); trole text; n integer;
begin
  if crole not in ('owner', 'admin', 'moderator') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_target = caller then raise exception 'you cannot lift your own restriction' using errcode = '42501'; end if;
  trole := coalesce((select role from public.staff_roles where user_id = p_target), 'user');
  if crole = 'moderator' and trole <> 'user' then raise exception 'forbidden' using errcode = '42501'; end if;
  if crole = 'admin' and trole not in ('user', 'moderator') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.moderation_actions set status = 'reversed', reversed_at = now(), reversed_by = caller
    where target_id = p_target and status = 'active' and kind in ('suspension', 'ban')
      and (expires_at is null or expires_at > now())
      and (crole <> 'moderator' or kind = 'suspension');            -- moderators can only lift suspensions
  get diagnostics n = row_count;
  if n = 0 then raise exception 'nothing to lift' using errcode = 'P0002'; end if;
  perform public.audit(caller, p_target, 'unban', jsonb_build_object('lifted', n, 'note', left(coalesce(p_note, ''), 200)));
  return n;
end $$;

-- ---------------------------------------------------------------- appeals
create table if not exists public.appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action_id uuid not null references public.moderation_actions(id) on delete cascade,
  message text not null check (char_length(message) between 20 and 2000),
  status text not null default 'pending' check (status in ('pending', 'under_review', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  response text check (response is null or char_length(response) <= 1000)
);
create unique index if not exists appeals_one_open_per_action on public.appeals (action_id) where status in ('pending', 'under_review');
alter table public.appeals enable row level security;
revoke all on public.appeals from anon, authenticated;
grant select on public.appeals to authenticated;
drop policy if exists "own appeals and staff" on public.appeals;
create policy "own appeals and staff" on public.appeals for select to authenticated using (user_id = (select auth.uid()) or public.is_staff());

-- What the affected person may see: no actor, no internal notes.
create or replace function public.my_restriction() returns jsonb
language plpgsql security definer stable set search_path = '' as $$
declare r public.moderation_actions; a public.appeals;
begin
  if auth.uid() is null then return null; end if;
  r := public.active_restriction(auth.uid());
  if r.id is null then return null; end if;
  select * into a from public.appeals where action_id = r.id order by created_at desc limit 1;
  return jsonb_build_object('action_id', r.id, 'kind', r.kind, 'reason_code', r.reason_code, 'explanation', r.explanation,
    'created_at', r.created_at, 'expires_at', r.expires_at, 'appeal_status', a.status, 'appeal_response', a.response);
end $$;

create or replace function public.submit_appeal(p_message text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r public.moderation_actions; new_id uuid;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  r := public.active_restriction(auth.uid());
  if r.id is null then raise exception 'no active restriction' using errcode = 'P0002'; end if;
  if (select count(*) from public.appeals where user_id = auth.uid() and created_at > now() - interval '24 hours') >= 3 then
    raise exception 'rate_limited' using errcode = 'P0001'; end if;
  if exists (select 1 from public.appeals where action_id = r.id and status in ('pending', 'under_review')) then
    raise exception 'already_open' using errcode = 'P0001'; end if;
  insert into public.appeals (user_id, action_id, message) values (auth.uid(), r.id, trim(p_message)) returning id into new_id;
  return new_id;
end $$;

create or replace function public.review_appeal(p_id uuid, p_decision text, p_response text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); crole text := public.role_of(auth.uid()); a public.appeals; m public.moderation_actions;
begin
  if crole not in ('owner', 'admin', 'moderator') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_decision not in ('under_review', 'approved', 'rejected') then raise exception 'invalid decision' using errcode = '22023'; end if;
  select * into a from public.appeals where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if a.status in ('approved', 'rejected') then raise exception 'already_reviewed' using errcode = 'P0001'; end if;
  select * into m from public.moderation_actions where id = a.action_id;
  if m.actor_id = caller then raise exception 'you cannot review an appeal against your own decision' using errcode = '42501'; end if;
  if a.user_id = caller then raise exception 'forbidden' using errcode = '42501'; end if;
  if crole = 'moderator' and m.kind <> 'suspension' then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.appeals set status = p_decision, reviewed_by = caller, reviewed_at = now(),
    response = nullif(left(trim(coalesce(p_response, '')), 1000), '') where id = p_id;
  if p_decision = 'approved' then
    update public.moderation_actions set status = 'reversed', reversed_at = now(), reversed_by = caller where id = m.id and status = 'active';
  end if;
  perform public.audit(caller, a.user_id, 'appeal_decision', jsonb_build_object('appeal_id', p_id, 'action_id', m.id, 'decision', p_decision));
end $$;

-- ---------------------------------------------------------------- reports and riddle review
alter table public.riddles add column if not exists review_status text not null default 'pending';
alter table public.riddles drop constraint if exists riddles_review_status_check;
alter table public.riddles add constraint riddles_review_status_check check (review_status in ('pending', 'approved', 'rejected', 'removed'));
alter table public.riddles add column if not exists rejection_reason text check (rejection_reason is null or char_length(rejection_reason) <= 300);
alter table public.riddles add column if not exists reviewed_by uuid references auth.users(id) on delete set null;
alter table public.riddles add column if not exists reviewed_at timestamptz;
alter table public.riddles add column if not exists submitted_by uuid references auth.users(id) on delete set null;
update public.riddles set review_status = 'approved' where approved and review_status = 'pending';

create or replace function public.riddles_track() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.submitted_by := auth.uid();                                  -- cannot be spoofed by the client
    if new.approved then new.review_status := 'approved'; end if;
    return new;
  end if;
  if new.approved and not old.approved then new.review_status := 'approved';
  elsif old.approved and not new.approved and new.review_status = 'approved' then new.review_status := 'removed'; end if;
  if new.review_status is distinct from old.review_status then new.reviewed_by := auth.uid(); new.reviewed_at := now(); end if;
  return new;
end $$;
drop trigger if exists riddles_track on public.riddles;
create trigger riddles_track before insert or update on public.riddles for each row execute function public.riddles_track();

create or replace function public.riddles_audit() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.review_status is distinct from old.review_status then
    perform public.audit(auth.uid(), new.submitted_by, 'riddle_' || new.review_status,
      jsonb_build_object('riddle_id', new.id, 'reason', new.rejection_reason));
  end if;
  return new;
end $$;
drop trigger if exists riddles_audit on public.riddles;
create trigger riddles_audit after update on public.riddles for each row execute function public.riddles_audit();

-- Staff (moderators too) review submissions through this function; only admins can edit riddle text or difficulty.
create or replace function public.review_riddle(p_id bigint, p_decision text, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.riddles;
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_decision not in ('approved', 'rejected', 'removed') then raise exception 'invalid decision' using errcode = '22023'; end if;
  select * into r from public.riddles where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if p_decision = 'removed' and r.review_status <> 'approved' then raise exception 'only approved riddles can be removed' using errcode = '22023'; end if;
  if p_decision in ('approved', 'rejected') and r.review_status = 'approved' then raise exception 'already approved' using errcode = '22023'; end if;
  update public.riddles set approved = (p_decision = 'approved'), review_status = p_decision,
    rejection_reason = case when p_decision = 'approved' then null else nullif(left(trim(coalesce(p_reason, '')), 300), '') end
    where id = p_id;
end $$;

create table if not exists public.riddle_reports (
  id uuid primary key default gen_random_uuid(),
  riddle_id bigint not null references public.riddles(id) on delete cascade,
  reporter_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  reason text not null check (char_length(reason) between 5 and 500),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  created_at timestamptz not null default now(),
  handled_by uuid references auth.users(id) on delete set null,
  handled_at timestamptz,
  unique (riddle_id, reporter_id)
);
alter table public.riddle_reports enable row level security;
revoke all on public.riddle_reports from anon, authenticated;
grant select on public.riddle_reports to authenticated;
grant insert (riddle_id, reason) on public.riddle_reports to authenticated;
drop policy if exists "members file reports" on public.riddle_reports;
drop policy if exists "staff read reports" on public.riddle_reports;
create policy "members file reports" on public.riddle_reports for insert to authenticated
  with check (reporter_id = (select auth.uid()) and not public.is_restricted());
create policy "staff read reports" on public.riddle_reports for select to authenticated using (public.is_staff());
create or replace function public.resolve_report(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('resolved', 'dismissed') then raise exception 'invalid status' using errcode = '22023'; end if;
  update public.riddle_reports set status = p_status, handled_by = auth.uid(), handled_at = now() where id = p_id and status = 'open';
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform public.audit(auth.uid(), null, 'report_' || p_status, jsonb_build_object('report_id', p_id));
end $$;

-- ---------------------------------------------------------------- dashboard queries (staff only, paged, no e-mail addresses)
create or replace function public.admin_list_users(p_search text default null, p_filter text default 'all', p_limit integer default 25,
                                                   p_offset integer default 0)
returns table (user_id uuid, display_name text, created_at timestamptz, last_sign_in_at timestamptz, role text, status text,
               submitted bigint, approved bigint, total bigint)
language plpgsql security definer stable set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  with base as (
    select u.id, coalesce(nullif(p.display_name, ''), 'user-' || left(u.id::text, 8)) as dn, u.created_at, u.last_sign_in_at,
           coalesce(sr.role, 'user') as role,
           case when exists (select 1 from public.moderation_actions m where m.target_id = u.id and m.kind = 'ban' and m.status = 'active') then 'banned'
                when exists (select 1 from public.moderation_actions m where m.target_id = u.id and m.kind = 'suspension' and m.status = 'active' and m.expires_at > now()) then 'suspended'
                else 'active' end as status,
           (select count(*) from public.riddles r where r.submitted_by = u.id) as submitted,
           (select count(*) from public.riddles r where r.submitted_by = u.id and r.review_status = 'approved') as approved
    from auth.users u
    left join public.user_progress p on p.user_id = u.id
    left join public.staff_roles sr on sr.user_id = u.id)
  select b.id, b.dn, b.created_at, b.last_sign_in_at, b.role, b.status, b.submitted, b.approved, count(*) over ()
  from base b
  where (p_search is null or p_search = '' or b.dn ilike '%' || replace(replace(p_search, '%', ''), '_', '') || '%' or b.id::text = p_search)
    and case coalesce(p_filter, 'all')
          when 'owner' then b.role = 'owner' when 'admin' then b.role = 'admin' when 'moderator' then b.role = 'moderator'
          when 'user' then b.role = 'user' when 'suspended' then b.status = 'suspended' when 'banned' then b.status = 'banned'
          else true end
  order by b.created_at desc
  limit greatest(1, least(coalesce(p_limit, 25), 50)) offset greatest(0, coalesce(p_offset, 0));
end $$;

create or replace function public.admin_user_history(p_target uuid) returns jsonb
language plpgsql security definer stable set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'actions', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at desc) from public.moderation_actions m where m.target_id = p_target), '[]'),
    'appeals', coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc) from public.appeals a where a.user_id = p_target), '[]'));
end $$;

create or replace function public.admin_overview() returns jsonb
language plpgsql security definer stable set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'users', (select count(*) from auth.users),
    'active_users', (select count(*) from auth.users where last_sign_in_at > now() - interval '30 days'),
    'pending_riddles', (select count(*) from public.riddles where review_status = 'pending'),
    'pending_avatars', (select count(*) from public.avatar_submissions where status = 'pending'),
    'open_appeals', (select count(*) from public.appeals where status in ('pending', 'under_review')),
    'open_reports', (select count(*) from public.riddle_reports where status = 'open'),
    'active_restrictions', (select count(*) from public.moderation_actions where kind in ('suspension', 'ban') and status = 'active'
                            and (expires_at is null or expires_at > now())));
end $$;

revoke all on function public.set_user_role(uuid, text), public.moderate_user(uuid, text, text, text, text, integer),
  public.lift_restriction(uuid, text), public.my_restriction(), public.submit_appeal(text), public.review_appeal(uuid, text, text),
  public.review_riddle(bigint, text, text), public.resolve_report(uuid, text),
  public.admin_list_users(text, text, integer, integer), public.admin_user_history(uuid), public.admin_overview() from public, anon;
grant execute on function public.set_user_role(uuid, text), public.moderate_user(uuid, text, text, text, text, integer),
  public.lift_restriction(uuid, text), public.my_restriction(), public.submit_appeal(text), public.review_appeal(uuid, text, text),
  public.review_riddle(bigint, text, text), public.resolve_report(uuid, text),
  public.admin_list_users(text, text, integer, integer), public.admin_user_history(uuid), public.admin_overview() to authenticated;

-- ---------------------------------------------------------------- enforcement on every protected write
drop policy if exists "members can add their own score" on public.scores;
create policy "members can add their own score" on public.scores for insert to authenticated
  with check (points >= 0 and points <= 100 and char_length(name) between 1 and 20 and user_id = (select auth.uid()) and not public.is_restricted());

drop policy if exists "own progress: insert" on public.user_progress;
drop policy if exists "own progress: update" on public.user_progress;
create policy "own progress: insert" on public.user_progress for insert to authenticated
  with check (user_id = (select auth.uid()) and not public.is_restricted());
create policy "own progress: update" on public.user_progress for update to authenticated
  using (user_id = (select auth.uid()) and not public.is_restricted()) with check (user_id = (select auth.uid()) and not public.is_restricted());
drop policy if exists "admins can read all progress" on public.user_progress;
create policy "admins can read all progress" on public.user_progress for select to authenticated using (public.is_admin());

drop policy if exists "own profile: insert" on public.profiles;
drop policy if exists "own profile: update" on public.profiles;
create policy "own profile: insert" on public.profiles for insert to authenticated
  with check (user_id = (select auth.uid()) and not public.is_restricted());
create policy "own profile: update" on public.profiles for update to authenticated
  using (user_id = (select auth.uid()) and not public.is_restricted()) with check (user_id = (select auth.uid()) and not public.is_restricted());

-- community riddles: anyone may still submit (the Classic site is anonymous), but a restricted member may not
drop policy if exists "anon can submit unapproved riddles" on public.riddles;
create policy "anon can submit unapproved riddles" on public.riddles for insert to anon, authenticated
  with check (approved = false and case when (select auth.uid()) is null then true else not public.is_restricted() end);
drop policy if exists "moderators can read all riddles" on public.riddles;
create policy "moderators can read all riddles" on public.riddles for select to authenticated using (public.is_staff());

-- avatars: moderators can review too; restricted members cannot upload
drop policy if exists "members read own submissions, admins read all" on public.avatar_submissions;
create policy "members read own submissions, admins read all" on public.avatar_submissions
  for select to authenticated using (user_id = (select auth.uid()) or public.is_staff());
drop policy if exists "avatar pending: admins preview" on storage.objects;
create policy "avatar pending: admins preview" on storage.objects
  for select to authenticated using (bucket_id = 'avatar-pending' and public.is_staff());
drop policy if exists "avatar uploads: members add to their own folder" on storage.objects;
create policy "avatar uploads: members add to their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatar-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text and not public.is_restricted());

create or replace function public.avatar_check_quota(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_restricted(p_user) then raise exception 'restricted' using errcode = 'P0001'; end if;
  if exists (select 1 from public.avatar_submissions where user_id = p_user and status = 'pending') then
    raise exception 'already_pending' using errcode = 'P0001';
  end if;
  if (select count(*) from public.avatar_submissions where user_id = p_user and created_at > now() - interval '24 hours') >= 5 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
end $$;

create or replace function public.avatar_review(p_id uuid, p_admin uuid, p_approve boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.avatar_submissions; old_path text; new_path text;
begin
  if not public.is_staff(p_admin) then raise exception 'not_admin' using errcode = 'P0001'; end if;
  select * into s from public.avatar_submissions where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if s.status <> 'pending' then raise exception 'already_reviewed' using errcode = 'P0001'; end if;
  new_path := s.user_id::text || '/' || s.id::text || '.webp';
  update public.avatar_submissions
    set status = case when p_approve then 'approved' else 'rejected' end,
        reason = case when p_approve then null else nullif(left(trim(coalesce(p_reason, '')), 200), '') end,
        reviewed_at = now(), reviewed_by = p_admin
    where id = p_id;
  if p_approve then
    select custom_avatar_path into old_path from public.profiles where user_id = s.user_id;
    insert into public.profiles (user_id, avatar, custom_avatar_path, updated_at)
      values (s.user_id, 'custom:image', new_path, now())
      on conflict (user_id) do update set avatar = 'custom:image', custom_avatar_path = new_path, updated_at = now();
  end if;
  perform public.audit(p_admin, s.user_id, case when p_approve then 'avatar_approved' else 'avatar_rejected' end, jsonb_build_object('submission_id', p_id));
  return jsonb_build_object('user_id', s.user_id, 'path', new_path, 'old_public_path', old_path);
end $$;
revoke all on function public.avatar_check_quota(uuid), public.avatar_review(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.avatar_check_quota(uuid), public.avatar_review(uuid, uuid, boolean, text) to service_role;
