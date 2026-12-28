-- Custom avatar uploads with admin approval (website v1.5 / desktop 0.2.8). Safe to re-run.
--
-- Trust model
--   * Members upload the raw file to the PRIVATE bucket `avatar-uploads` (own folder only; 2 MB, png/jpeg/webp enforced by the bucket).
--   * Only the `avatars` Edge Function (service role, key never leaves Supabase) can read that file. It checks size and the real
--     image bytes, re-encodes to a 256x256 WebP (dropping metadata and anything that is not pixels), and stores the result in the
--     PRIVATE bucket `avatar-pending`, then records a 'pending' row. Only admins can read `avatar-pending`.
--   * Only the Edge Function (after verifying the caller is an admin) can approve/reject. Approval copies the image to the public
--     bucket `avatars`; rejection deletes it. Clients can never write to `avatars` or to the columns that point at it.

-- ---------------------------------------------------------------- profiles: lock down who can set what
alter table public.profiles add column if not exists custom_avatar_path text;
alter table public.profiles drop constraint if exists profiles_custom_avatar_path_check;
alter table public.profiles add constraint profiles_custom_avatar_path_check
  check (custom_avatar_path is null or custom_avatar_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$');

-- Members may choose a preset (or switch back to their approved custom image via avatar = 'custom:image') but can never write
-- custom_avatar_path: that column is only changed by the moderation function below.
revoke insert, update, delete on public.profiles from anon, authenticated;
grant insert (user_id, avatar, updated_at), update (avatar, updated_at), delete on public.profiles to authenticated;

-- ---------------------------------------------------------------- submissions
create table if not exists public.avatar_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reason text check (reason is null or char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null
);
create unique index if not exists avatar_one_pending_per_member on public.avatar_submissions (user_id) where status = 'pending';
create index if not exists avatar_submissions_user_created on public.avatar_submissions (user_id, created_at desc);
alter table public.avatar_submissions enable row level security;
revoke all on public.avatar_submissions from anon, authenticated;
grant select on public.avatar_submissions to authenticated;
drop policy if exists "members read own submissions, admins read all" on public.avatar_submissions;
create policy "members read own submissions, admins read all" on public.avatar_submissions
  for select to authenticated using (user_id = (select auth.uid()) or public.is_admin());
-- No insert/update/delete policies or grants: only the service-only functions below change this table.

-- ---------------------------------------------------------------- service-only functions
create or replace function public.avatar_check_quota(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.avatar_submissions where user_id = p_user and status = 'pending') then
    raise exception 'already_pending' using errcode = 'P0001';
  end if;
  if (select count(*) from public.avatar_submissions where user_id = p_user and created_at > now() - interval '24 hours') >= 5 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
end $$;

create or replace function public.avatar_submit(p_user uuid, p_display_name text, p_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  perform public.avatar_check_quota(p_user);
  insert into public.avatar_submissions (id, user_id, display_name)
    values (p_id, p_user, left(coalesce(p_display_name, ''), 20));
  return p_id;
end $$;

-- Returns what the caller must clean up in storage. Object name is always "<user_id>/<submission_id>.webp".
create or replace function public.avatar_review(p_id uuid, p_admin uuid, p_approve boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.avatar_submissions; old_path text; new_path text;
begin
  if not exists (select 1 from public.admins where user_id = p_admin) then raise exception 'not_admin' using errcode = 'P0001'; end if;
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
  return jsonb_build_object('user_id', s.user_id, 'path', new_path, 'old_public_path', old_path);
end $$;

revoke all on function public.avatar_check_quota(uuid), public.avatar_submit(uuid, text, uuid),
  public.avatar_review(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.avatar_check_quota(uuid), public.avatar_submit(uuid, text, uuid),
  public.avatar_review(uuid, uuid, boolean, text) to service_role;

-- ---------------------------------------------------------------- storage
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('avatar-uploads', 'avatar-uploads', false, 2097152, array['image/png', 'image/jpeg', 'image/webp']),
  ('avatar-pending', 'avatar-pending', false, 262144, array['image/webp']),
  ('avatars',        'avatars',        true,  262144, array['image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "avatar uploads: members add to their own folder" on storage.objects;
drop policy if exists "avatar uploads: members remove their own" on storage.objects;  -- (removed: a delete needs a select policy, and raw uploads must stay unreadable; the Edge Function deletes them)
drop policy if exists "avatar pending: admins preview" on storage.objects;
create policy "avatar uploads: members add to their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatar-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "avatar pending: admins preview" on storage.objects
  for select to authenticated using (bucket_id = 'avatar-pending' and public.is_admin());
-- Nothing else: no client can read or delete avatar-uploads (the Edge Function deletes raw files), nor write avatar-pending, or write/list the public avatars bucket.

-- ---------------------------------------------------------------- leaderboard carries the approved image path
drop view if exists public.leaderboard;
create view public.leaderboard with (security_invoker = true) as
  select s.user_id,
         (array_agg(s.name order by s.created_at desc))[1] as name,
         sum(s.points)::int as points,
         count(*)::int as days_solved,
         max(s.created_at) as last_scored,
         max(p.avatar) as avatar,
         max(p.custom_avatar_path) as custom_avatar_path
  from public.scores s
  left join public.profiles p on p.user_id = s.user_id
  where s.user_id is not null
  group by s.user_id;
grant select on public.leaderboard to anon, authenticated;
