# Roles, moderation and appeals

Roles: `owner` > `admin` > `moderator` > `user`, stored in `public.staff_roles` (keyed by the immutable `auth.users.id`).
Everything is enforced in Postgres (RLS + SECURITY DEFINER functions) and evaluated on every request, so a revoked
role or a new ban takes effect immediately for existing sessions. The website and the desktop app share the same backend.

## Migration order
1. `20261230000000_difficulty.sql` (difficulty, long-form flag, daily pick)
2. `20261230100000_roles_moderation.sql` (roles, moderation, appeals, reports, audit log)
3. Redeploy the `avatars` Edge Function (moderators may now review avatars).

Existing admins are migrated to `admin`. The legacy `admins` table is left in place (unused).

## Owner bootstrap (once, from the Supabase SQL editor)
1. Find the User-4945 account id in Authentication → Users (verify the e-mail is confirmed).
2. Run: `select public.bootstrap_owner('<that-uuid>');`
It fails if an owner already exists or the account is unverified. It cannot be called from the website/API.

## Permission matrix
- Owner: everything; cannot be demoted, banned or modified. Appoints/demotes admins.
- Admin: moderators (appoint/remove), warn/suspend/ban/lift on users and moderators, riddles, avatars, appeals, audit log.
- Moderator: warnings, suspensions up to 30 days on plain users, riddle/avatar review, reports, suspension appeals.
- Nobody can change their own role or lift their own restriction; you cannot review an appeal against your own decision.

## Known limitations
- Anonymous riddle submissions cannot be tied to an account, so bans cannot block guests.
- The leaderboard does not hide banned users.
- Last-active comes from Supabase's `last_sign_in_at`.
- Restricted staff are treated as plain users until the restriction ends.

## Deployment checklist
- [ ] Review PRs; apply both migrations; redeploy `avatars`; run `bootstrap_owner`.
- [ ] Sign in as owner, open Account → Administration dashboard.
- [ ] Test with throwaway accounts only (suspend, appeal, lift).
- [ ] Desktop shows the live site, so no new desktop release is required for these changes.
