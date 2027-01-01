// Runs the real migration on an in-memory Postgres and checks RLS / admin / sync behaviour.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const ADMIN_EMAIL = 'sayul24@outlook.com';
const ALICE = '00000000-0000-0000-0000-0000000000b1';
const BOB = '00000000-0000-0000-0000-0000000000b2';
const MALLORY = '00000000-0000-0000-0000-0000000000c1';

// Run SQL as a given API role / user (mimics PostgREST: role + JWT claims).
async function as(role, uid, sql, params) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid || ''}', false); set role ${role};`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
}
const fails = (p) => assert.rejects(p);

before(async () => {
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(), created_at timestamptz default now(), last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users (id,email) values ('${ADMIN}','${ADMIN_EMAIL}'),('${ALICE}','alice@example.com'),
      ('${BOB}','bob@example.com'),('${MALLORY}','mallory@example.com');

    -- live schema before the migration (with the old e-mail based policies)
    create table public.riddles (id bigint generated always as identity primary key, created_at timestamptz default now(),
      question text unique, answer text, difficulty text, category text, approved boolean default false, source text default 'Community');
    create table public.scores (id bigint generated always as identity primary key, created_at timestamptz default now(),
      name text, points int, riddle_id bigint references public.riddles(id));
    alter table public.riddles enable row level security; alter table public.scores enable row level security;
    grant select, insert, update, delete on public.riddles, public.scores to anon, authenticated;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    create policy "public can read approved riddles" on public.riddles for select using (approved = true);
    create policy "anon can submit unapproved riddles" on public.riddles for insert with check (approved = false);
    create policy "anyone can read scores" on public.scores for select using (true);
    create policy "anyone can add a score" on public.scores for insert with check (points between 0 and 100);
    create policy "admins can add riddles" on public.riddles for insert with check (false);
    create policy "admins can delete riddles" on public.riddles for delete using (false);
    create policy "moderators can approve riddles" on public.riddles for update using (false);
    create policy "moderators can read all riddles" on public.riddles for select using (false);
    create policy "admins can delete scores" on public.scores for delete using (false);
    insert into public.riddles (question, answer, difficulty, approved) values ('Q1','A1','easy',true),('Q2','A2','hard',false);
  `);
  await db.exec(readFileSync(new URL('../migrations/20261226000000_accounts.sql', import.meta.url), 'utf8'));
  await db.exec(`grant select, insert, update, delete on public.admins, public.user_progress to authenticated;
                 grant select, insert on public.scores to anon;`);   // mimic Supabase default grants
  await db.exec(readFileSync(new URL('../migrations/20261226130000_members_only_leaderboard.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../migrations/20261227000000_avatars.sql', import.meta.url), 'utf8'));
  await db.exec(`grant select, insert, update, delete on public.profiles to authenticated; grant select on public.profiles to anon;`);
  // minimal stand-in for Supabase Storage + the service role
  await db.exec(`
    create role service_role nologin bypassrls;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable
      as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
    grant usage on schema storage to anon, authenticated, service_role;
    grant select, insert, update, delete on storage.objects to authenticated;
    grant usage on schema public to service_role; grant all on all tables in schema public to service_role;
  `);
  await db.exec(readFileSync(new URL('../migrations/20261228000000_custom_avatars.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../migrations/20261228210000_stable_daily_riddle.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../migrations/20261230000000_difficulty.sql', import.meta.url), 'utf8'));
  await db.exec(`grant select, insert, update, delete on public.scores to authenticated;`).catch(() => {});
  { const t=readFileSync(new URL('../migrations/20261230100000_roles_moderation.sql', import.meta.url), 'utf8'); try { await db.exec(t); } catch(e){ console.log('ERR',e.message,e.position,'\n',t.slice(Math.max(0,e.position-200),+e.position+80)); throw e; } }
  await db.exec(readFileSync(new URL('../migrations/20270101000000_locked_answers.sql', import.meta.url), 'utf8'));
});

test('migrations are re-runnable', async () => {
  for (const f of ['20261226000000_accounts.sql', '20261226130000_members_only_leaderboard.sql', '20261227000000_avatars.sql', '20261228000000_custom_avatars.sql', '20261228210000_stable_daily_riddle.sql', '20261230000000_difficulty.sql', '20261230100000_roles_moderation.sql', '20270101000000_locked_answers.sql'])
    await db.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
});

test('existing admin email was seeded into admins; others were not', async () => {
  const r = await db.query('select user_id from public.admins');
  assert.deepEqual(r.rows.map((x) => x.user_id), [ADMIN]);
});

test('is_admin(): true for admin, false for members, not callable by anon', async () => {
  assert.equal((await as('authenticated', ADMIN, 'select public.is_admin() a')).rows[0].a, true);
  assert.equal((await as('authenticated', ALICE, 'select public.is_admin() a')).rows[0].a, false);
  await fails(as('anon', '', 'select public.is_admin()'));
});

test('admins table: members cannot read others, cannot promote themselves', async () => {
  assert.equal((await as('authenticated', ALICE, 'select * from public.admins')).rows.length, 0);
  assert.equal((await as('authenticated', ADMIN, 'select * from public.admins')).rows.length, 1);
  await fails(as('authenticated', MALLORY, 'insert into public.admins (user_id) values ($1)', [MALLORY]));
  await fails(as('authenticated', MALLORY, 'update public.admins set user_id = $1 returning 1', [MALLORY]));
  await fails(as('authenticated', MALLORY, 'delete from public.admins'));
  await fails(as('anon', '', 'select * from public.admins'));
});

test('changing e-mail to an admin address does not grant admin', async () => {
  await db.exec(`update auth.users set email='${ADMIN_EMAIL}-x' where id='${MALLORY}'; update auth.users set email='mallory@example.com' where id='${MALLORY}'`);
  assert.equal((await as('authenticated', MALLORY, 'select public.is_admin() a')).rows[0].a, false);
});

test('riddles: public sees approved only; admin sees all; moderation is admin-only', async () => {
  assert.equal((await as('anon', '', 'select id from public.riddles')).rows.length, 1);
  assert.equal((await as('authenticated', ALICE, 'select id from public.riddles')).rows.length, 1);
  assert.equal((await as('authenticated', ADMIN, 'select id from public.riddles')).rows.length, 2);
  assert.equal((await as('authenticated', ALICE, "update public.riddles set approved=true where question='Q2' returning 1")).rows.length, 0);
  assert.equal((await as('authenticated', ALICE, "delete from public.riddles where question='Q1' returning 1")).rows.length, 0);
  await fails(as('authenticated', ALICE, "insert into public.riddles (question, answer, approved) values ('X','Y',true)"));
  await fails(as('anon', '', "insert into public.riddles (question, answer, approved) values ('X2','Y',true)"));
  // guests can still submit unapproved riddles
  await as('anon', '', "insert into public.riddles (question, answer, approved) values ('Guest Q','g',false)");
  assert.equal((await as('authenticated', ADMIN, "update public.riddles set approved=true where question='Q2' returning 1")).rows.length, 1);
  await as('authenticated', ADMIN, "insert into public.riddles (question, answer, approved) values ('Imported','i',true)");
});

let TODAY;
async function solvedToday(uid) {
  const { rows: [r] } = await db.query('select public.current_daily_id() as id');
  TODAY = r.id;
  await db.query("insert into public.daily_solves (user_id, day, riddle_id) values ($1, (now() at time zone 'utc')::date, $2) on conflict do nothing", [uid, r.id]);
}
test('scores: members only, own id only, one per day, only admin deletes', async () => {
  // guests can no longer post scores, with or without a user id
  await fails(as('anon', '', "insert into public.scores (name, points) values ('guest', 10)"));
  await fails(as('anon', '', "insert into public.scores (name, points, user_id) values ('x', 20, $1)", [BOB]));
  // members can post their own
  await solvedToday(ALICE); await solvedToday(BOB);
  await as('authenticated', ALICE, `insert into public.scores (name, points, user_id, riddle_id) values ('alice', 20, $1, ${TODAY})`, [ALICE]);
  await as('authenticated', BOB, `insert into public.scores (name, points, user_id, riddle_id) values ('bob', 30, $1, ${TODAY})`, [BOB]);
  // ...but not as someone else, without an id, out of range, or with an empty name
  await fails(as('authenticated', ALICE, `insert into public.scores (name, points, user_id, riddle_id) values ('x', 20, $1, ${TODAY})`, [BOB]));
  await fails(as('authenticated', ALICE, "insert into public.scores (name, points) values ('x', 20)"));
  await fails(as('authenticated', ALICE, `insert into public.scores (name, points, user_id, riddle_id) values ('x', 999, $1, ${TODAY})`, [ALICE]));
  await fails(as('authenticated', ALICE, `insert into public.scores (name, points, user_id, riddle_id) values ('', 10, $1, ${TODAY})`, [ALICE]));
  // one score per member per day
  await fails(as('authenticated', ALICE, `insert into public.scores (name, points, user_id, riddle_id) values ('alice', 10, $1, ${TODAY})`, [ALICE]));
  // everyone can read; the leaderboard view totals per member
  assert.equal((await as('anon', '', 'select * from public.scores')).rows.length, 2);
  const lb = (await as('anon', '', 'select name, points from public.leaderboard order by points desc')).rows;
  assert.deepEqual(lb.map((r) => [r.name, r.points]), [['bob', 30], ['alice', 20]]);
  // only admins delete
  assert.equal((await as('authenticated', ALICE, 'delete from public.scores returning 1')).rows.length, 0);
  assert.equal((await as('authenticated', ADMIN, 'delete from public.scores returning 1')).rows.length, 2);
});

test('user_progress: owner-only, admin read-only, anon none', async () => {
  const day = (d, id, pts) => JSON.stringify({ [d]: { id, pts } });
  await as('authenticated', ALICE, 'select public.merge_progress($1::jsonb, $2)', [day('2026-12-24', 1, 10), 'Alice']);
  await as('authenticated', BOB, 'select public.merge_progress($1::jsonb, $2)', [day('2026-12-25', 2, 30), 'Bob']);
  assert.equal((await as('authenticated', ALICE, 'select * from public.user_progress')).rows.length, 1);
  assert.equal((await as('authenticated', BOB, 'select user_id from public.user_progress')).rows[0].user_id, BOB);
  assert.equal((await as('authenticated', ADMIN, 'select * from public.user_progress')).rows.length, 2);
  await fails(as('anon', '', 'select * from public.user_progress'));
  await fails(as('authenticated', ALICE, "insert into public.user_progress (user_id) values ($1)", [BOB]));
  assert.equal((await as('authenticated', ALICE, "update public.user_progress set display_name='hax' where user_id=$1 returning 1", [BOB])).rows.length, 0);
  assert.equal((await as('authenticated', ADMIN, "update public.user_progress set display_name='hax' where user_id=$1 returning 1", [BOB])).rows.length, 0);
  assert.equal((await as('authenticated', ALICE, "delete from public.user_progress where user_id=$1 returning 1", [BOB])).rows.length, 0);
  await fails(as('authenticated', ALICE, "update public.user_progress set display_name='this name is far too long to be valid' where user_id=$1", [ALICE]));
});

test('cross-device sync: merges are a union and existing days are never overwritten', async () => {
  // "device 1" and "device 2" are the same account solving different days, then replaying old data
  await as('authenticated', ALICE, 'select public.merge_progress($1::jsonb)', [JSON.stringify({ '2026-12-25': { id: 5, pts: 20 } })]);
  await as('authenticated', ALICE, 'select public.merge_progress($1::jsonb)', [JSON.stringify({ '2026-12-26': { id: 6, pts: 30 } })]);
  // a stale device tries to overwrite 2026-12-24 with different data
  await as('authenticated', ALICE, 'select public.merge_progress($1::jsonb)', [JSON.stringify({ '2026-12-24': { id: 99, pts: 100 } })]);
  const r = (await as('authenticated', ALICE, 'select solved from public.user_progress')).rows[0].solved;
  assert.deepEqual(Object.keys(r).sort(), ['2026-12-24', '2026-12-25', '2026-12-26']);
  assert.equal(r['2026-12-24'].pts, 10);
  assert.equal(r['2026-12-24'].id, 1);
});

test('merge_progress validates input and requires sign-in', async () => {
  await fails(as('anon', '', "select public.merge_progress('{}'::jsonb)"));
  await fails(as('authenticated', ALICE, "select public.merge_progress('[]'::jsonb)"));
  const bad = JSON.stringify({ 'not-a-date': { id: 1, pts: 10 }, '2026-01-01': { id: 1, pts: 5000 }, '2026-01-02': { id: 'x', pts: 1 }, '2026-01-03': { id: 3, pts: 10 } });
  const r = (await as('authenticated', BOB, 'select (public.merge_progress($1::jsonb)).solved s', [bad])).rows[0].s;
  assert.ok(r['2026-01-03']); assert.ok(!r['not-a-date']); assert.ok(!r['2026-01-01']); assert.ok(!r['2026-01-02']);
});

test('deleting an auth user removes their progress and admin row; scores are kept anonymously', async () => {
  await solvedToday(MALLORY);
  await as('authenticated', MALLORY, `insert into public.scores (name, points, user_id, riddle_id) values ('m', 1, $1, ${TODAY})`, [MALLORY]);
  await db.exec(`delete from auth.users where id='${MALLORY}'`);
  const s = await db.query("select user_id from public.scores where name='m'");
  assert.equal(s.rows[0].user_id, null);
});

test('profiles: public read, own-only writes, avatar format enforced, anon cannot write', async () => {
  await as('authenticated', ALICE, `insert into public.profiles(user_id, avatar) values ('${ALICE}','fox:teal')`);
  assert.equal((await as('anon', null, 'select avatar from public.profiles')).rows[0].avatar, 'fox:teal');
  await fails(as('authenticated', MALLORY, `insert into public.profiles(user_id, avatar) values ('${BOB}','owl:rose')`));
  await fails(as('authenticated', ALICE, `insert into public.profiles(user_id, avatar) values ('${ALICE}','<script>')`));
  await as('authenticated', MALLORY, `update public.profiles set avatar='cat:sky' where user_id='${ALICE}'`);
  assert.equal((await as('anon', null, 'select avatar from public.profiles')).rows[0].avatar, 'fox:teal');
  await as('authenticated', ALICE, `update public.profiles set avatar='owl:rose' where user_id='${ALICE}'`);
  assert.equal((await as('anon', null, 'select avatar from public.profiles')).rows[0].avatar, 'owl:rose');
  await fails(as('anon', null, `insert into public.profiles(user_id, avatar) values ('${BOB}','cat:sky')`));
});

test('leaderboard view exposes the avatar', async () => {
  const r = await as('anon', null, 'select * from public.leaderboard');
  assert.ok('avatar' in (r.fields ? Object.fromEntries(r.fields.map(f => [f.name, 1])) : r.rows[0] || {}));
});

// ---------------------------------------------------------------- custom avatars
const SUB1 = '11111111-1111-4111-8111-111111111111';
const SUB2 = '22222222-2222-4222-8222-222222222222';
const svc = (sql, params) => as('service_role', '', sql, params);

test('custom avatars: members cannot write the image pointer or bypass moderation via profiles', async () => {
  const path = `${ALICE}/${SUB1}.webp`;
  await fails(as('authenticated', ALICE, `update public.profiles set custom_avatar_path='${path}' where user_id='${ALICE}'`));
  await fails(as('authenticated', ALICE, `insert into public.profiles(user_id, avatar, custom_avatar_path) values ('${BOB}','fox:teal','${path}')`));
  await fails(as('authenticated', BOB, `insert into public.profiles(user_id, avatar, custom_avatar_path) values ('${BOB}','fox:teal','${path}')`));
  // choosing presets still works
  await as('authenticated', BOB, `insert into public.profiles(user_id, avatar) values ('${BOB}','ceocat:indigo')`);
  await as('authenticated', ALICE, `update public.profiles set avatar='ceocat:coral' where user_id='${ALICE}'`);
});

test('custom avatars: members and anon cannot touch submissions or call the moderation functions', async () => {
  for (const role of ['anon', 'authenticated']) {
    await fails(as(role, ALICE, `insert into public.avatar_submissions (user_id, display_name) values ('${ALICE}','x')`));
    await fails(as(role, ALICE, `select public.avatar_submit('${ALICE}', 'Alice', '${SUB1}')`));
    await fails(as(role, ADMIN, `select public.avatar_review('${SUB1}', '${ADMIN}', true, null)`));
    await fails(as(role, ALICE, `select public.avatar_check_quota('${ALICE}')`));
  }
});

test('custom avatars: submit -> pending, private to owner and admins, one pending at a time', async () => {
  await svc(`select public.avatar_submit($1, 'Alice', $2)`, [ALICE, SUB1]);
  assert.equal((await as('authenticated', ALICE, 'select status from public.avatar_submissions')).rows[0].status, 'pending');
  assert.equal((await as('authenticated', BOB, 'select * from public.avatar_submissions')).rows.length, 0);
  assert.equal((await as('authenticated', ADMIN, 'select display_name from public.avatar_submissions')).rows[0].display_name, 'Alice');
  assert.equal((await as('anon', '', 'select * from public.profiles where custom_avatar_path is not null')).rows.length, 0);
  await assert.rejects(svc(`select public.avatar_submit($1, 'Alice', $2)`, [ALICE, SUB2]), /already_pending/);
  // members cannot edit or delete their submission
  assert.equal((await as('authenticated', ALICE, `update public.avatar_submissions set status='approved' returning 1`).catch(() => ({ rows: [] }))).rows.length, 0);
  assert.equal((await as('authenticated', ALICE, 'select status from public.avatar_submissions')).rows[0].status, 'pending');
});

test('custom avatars: only admins review; rejection keeps the old avatar and records the reason', async () => {
  await assert.rejects(svc(`select public.avatar_review($1, $2, true, null)`, [SUB1, BOB]), /not_admin/);
  const r = (await svc(`select public.avatar_review($1, $2, false, '  not a face  ')`, [SUB1, ADMIN])).rows[0].avatar_review;
  assert.equal(r.old_public_path, null);
  const row = (await as('authenticated', ALICE, 'select status, reason from public.avatar_submissions')).rows[0];
  assert.deepEqual([row.status, row.reason], ['rejected', 'not a face']);
  assert.equal((await as('anon', '', `select avatar, custom_avatar_path from public.profiles where user_id='${ALICE}'`)).rows[0].avatar, 'ceocat:coral');
  await assert.rejects(svc(`select public.avatar_review($1, $2, true, null)`, [SUB1, ADMIN]), /already_reviewed/);
});

test('custom avatars: approval updates profile and leaderboard, returns old image for cleanup', async () => {
  await svc(`select public.avatar_submit($1, 'Alice', $2)`, [ALICE, SUB2]);
  const r1 = (await svc(`select public.avatar_review($1, $2, true, null)`, [SUB2, ADMIN])).rows[0].avatar_review;
  assert.equal(r1.path, `${ALICE}/${SUB2}.webp`);
  const prof = (await as('anon', '', `select avatar, custom_avatar_path from public.profiles where user_id='${ALICE}'`)).rows[0];
  assert.deepEqual([prof.avatar, prof.custom_avatar_path], ['custom:image', `${ALICE}/${SUB2}.webp`]);
  // a member can switch back to a preset without losing the approved image
  await as('authenticated', ALICE, `update public.profiles set avatar='fox:teal' where user_id='${ALICE}'`);
  assert.equal((await as('anon', '', `select custom_avatar_path from public.profiles where user_id='${ALICE}'`)).rows[0].custom_avatar_path, `${ALICE}/${SUB2}.webp`);
  // new profile (no row yet) is created on approval
  const NEW = '00000000-0000-0000-0000-0000000000e1';
  await db.exec(`insert into auth.users values ('${NEW}','new@example.com')`);
  await svc(`select public.avatar_submit($1, 'Newbie', $2)`, [NEW, '33333333-3333-4333-8333-333333333333']);
  await svc(`select public.avatar_review('33333333-3333-4333-8333-333333333333', $1, true, null)`, [ADMIN]);
  assert.equal((await as('anon', '', `select avatar from public.profiles where user_id='${NEW}'`)).rows[0].avatar, 'custom:image');
  // leaderboard exposes it
  await solvedToday(NEW);
  await as('authenticated', NEW, `insert into public.scores (name, points, user_id, riddle_id) values ('newbie', 5, $1, ${TODAY})`, [NEW]);
  const lb = (await as('anon', '', `select avatar, custom_avatar_path from public.leaderboard where user_id='${NEW}'`)).rows[0];
  assert.deepEqual([lb.avatar, lb.custom_avatar_path], ['custom:image', `${NEW}/33333333-3333-4333-8333-333333333333.webp`]);
});

test('custom avatars: rate limit of 5 submissions per rolling day', async () => {
  const U = '00000000-0000-0000-0000-0000000000d1';
  await db.exec(`insert into auth.users values ('${U}','rate@example.com')`);
  for (let i = 0; i < 5; i++) {
    const id = `44444444-4444-4444-8444-44444444444${i}`;
    await svc(`select public.avatar_submit($1, 'R', $2)`, [U, id]);
    await svc(`select public.avatar_review($1, $2, false, 'no')`, [id, ADMIN]);
  }
  await assert.rejects(svc(`select public.avatar_submit($1, 'R', gen_random_uuid())`, [U]), /rate_limited/);
});

test('custom avatars: storage policies', async () => {
  const ins = (uid, bucket, name) => as('authenticated', uid, `insert into storage.objects (bucket_id, name) values ('${bucket}', '${name}')`);
  await ins(ALICE, 'avatar-uploads', `${ALICE}/a.png`);
  await fails(ins(ALICE, 'avatar-uploads', `${BOB}/a.png`));            // not someone else's folder
  await fails(ins(ALICE, 'avatar-pending', `${ALICE}/a.webp`));          // cannot write pending
  await fails(ins(ALICE, 'avatars', `${ALICE}/a.webp`));                 // cannot write the public bucket
  await fails(as('anon', '', `insert into storage.objects (bucket_id, name) values ('avatar-uploads', 'x/y.png')`));
  assert.equal((await as('authenticated', ALICE, `select * from storage.objects where bucket_id='avatar-uploads'`)).rows.length, 0); // nobody reads raw uploads
  await db.exec(`insert into storage.objects (bucket_id, name) values ('avatar-pending', '${ALICE}/p.webp')`);
  assert.equal((await as('authenticated', ALICE, `select * from storage.objects where bucket_id='avatar-pending'`)).rows.length, 0);
  assert.equal((await as('authenticated', ADMIN, `select * from storage.objects where bucket_id='avatar-pending'`)).rows.length, 1);
  assert.equal((await as('authenticated', ALICE, `delete from storage.objects where bucket_id='avatar-uploads' returning 1`).catch(() => ({ rows: [] }))).rows.length, 0); // only the Edge Function deletes
  const b = (await db.query(`select id, public, file_size_limit, allowed_mime_types from storage.buckets order by id`)).rows;
  assert.deepEqual(b.map((x) => [x.id, x.public, Number(x.file_size_limit)]), [['avatar-pending', false, 262144], ['avatar-uploads', false, 2097152], ['avatars', true, 262144]]);
  assert.deepEqual(b.find((x) => x.id === 'avatar-uploads').allowed_mime_types, ['image/png', 'image/jpeg', 'image/webp']);
});

test('daily riddle: picked once per day and stable when riddles are added; past days keep what was played', async () => {
  const first = (await as('anon', '', 'select id from public.daily_riddle()')).rows;
  assert.equal(first.length, 1);
  for (let i = 0; i < 5; i++) await db.exec(`insert into public.riddles (question, answer, difficulty, approved) values ('new ${i}', 'a', 'easy', true)`);
  const again = (await as('anon', '', 'select id from public.daily_riddle()')).rows;
  assert.deepEqual(again, first);                                   // same riddle even though the pool grew
  assert.equal((await as('anon', '', 'select count(*)::int c from public.daily_riddles')).rows[0].c >= 1, true);
  await fails(as('authenticated', ALICE, `insert into public.daily_riddles (day, riddle_id) values ('2030-01-01', 1)`));
  await fails(as('anon', '', `update public.daily_riddles set riddle_id = 1`));
});

// ---------------------------------------------------------------- difficulty
test('difficulty: unknown is classified once, authored levels are never overwritten, text is never changed', async () => {
  const q = (n) => 'word '.repeat(n).trim() + '.';
  const ins = async (question, difficulty) => (await db.query(
    `insert into public.riddles (question, answer, difficulty, approved) values ($1, 'a', $2, true) returning difficulty, difficulty_source, long_form, question`, [question, difficulty])).rows[0];
  const easy = await ins('What has keys but cannot open locks?', 'unknown');
  assert.deepEqual([easy.difficulty, easy.difficulty_source], ['easy', 'auto']);
  const medium = await ins('One. Two. Three. Four. Five clues here.', 'unknown');
  assert.deepEqual([medium.difficulty, medium.difficulty_source], ['medium', 'auto']);
  const hard = await ins(('Clue number one is here. ').repeat(8), 'unknown');
  assert.equal(hard.difficulty, 'hard');
  const authored = await ins('Short one?', 'hard');
  assert.deepEqual([authored.difficulty, authored.difficulty_source], ['hard', 'author']);
  assert.equal(hard.question.length, ('Clue number one is here. ').repeat(8).length);   // nothing truncated
});
test('difficulty: long_form follows the configured recommended length', async () => {
  const long = (await db.query(`insert into public.riddles (question, answer, difficulty, approved) values ($1, 'a', 'easy', true) returning id, long_form`, ['x'.repeat(260)])).rows[0];
  assert.equal(long.long_form, true);                                   // 260 > 250 for easy
  const ok = (await db.query(`insert into public.riddles (question, answer, difficulty, approved) values ($1, 'a', 'easy', true) returning long_form`, ['x'.repeat(250)])).rows[0];
  assert.equal(ok.long_form, false);
  await fails(as('authenticated', ALICE, `select public.set_difficulty_limit('easy', 400)`));           // members cannot
  await fails(as('authenticated', ADMIN, `select public.set_difficulty_limit('easy', 10)`));            // out of range
  await as('authenticated', ADMIN, `select public.set_difficulty_limit('easy', 400)`);
  assert.equal((await db.query(`select long_form from public.riddles where id=${long.id}`)).rows[0].long_form, false);
  await as('authenticated', ADMIN, `select public.set_difficulty_limit('easy', 250)`);
  assert.equal((await db.query(`select long_form from public.riddles where id=${long.id}`)).rows[0].long_form, true);
  await as('authenticated', ALICE, `update public.difficulty_config set max_chars = 20000`);   // silently matches no rows
  assert.equal((await db.query(`select max_chars from public.difficulty_config where difficulty='easy'`)).rows[0].max_chars, 250);
});
test('difficulty: an admin edit is recorded as such', async () => {
  const r = (await db.query(`insert into public.riddles (question, answer, difficulty, approved) values ('Q?', 'a', 'easy', true) returning id`)).rows[0];
  await as('authenticated', ADMIN, `update public.riddles set difficulty = 'hard' where id = ${r.id}`);
  assert.deepEqual((await db.query(`select difficulty, difficulty_source from public.riddles where id=${r.id}`)).rows[0], { difficulty: 'hard', difficulty_source: 'admin' });
});
test('difficulty: mcq_answer matches the page rule (4+ words or 28+ characters)', async () => {
  let n = 0;
  const mk = async (a) => (await db.query(`insert into public.riddles (question, answer, difficulty, approved) values ($2, $1, 'easy', true) returning mcq_answer`, [a, `Q mcq ${n++}?`])).rows[0].mcq_answer;
  assert.equal(await mk('A coffin'), false);
  assert.equal(await mk('The shadow of a tree'), true);
  assert.equal(await mk('Supercalifragilisticexpialidocious!!'), true);
});
test('difficulty: the daily pick skips long-form puzzles', async () => {
  await db.exec(`delete from public.daily_solves; delete from public.scores; delete from public.daily_riddles; delete from public.riddles;`);
  await db.exec(`insert into public.riddles (question, answer, difficulty, approved) values ('${'y'.repeat(900)}', 'a', 'easy', true), ('Short one?', 'b', 'easy', true)`);
  const picked = (await as('anon', '', 'select question from public.daily_riddle()')).rows[0].question;
  assert.equal(picked, 'Short one?');
});

// ---------------------------------------------------------------- roles & moderation
const OWNER = '00000000-0000-0000-0000-0000000000f1';
const MOD = '00000000-0000-0000-0000-0000000000f2';
const V = '00000000-0000-0000-0000-0000000000f3';   // victim
test('roles: owner bootstrap is service-side only, once, verified accounts only', async () => {
  await db.exec(`insert into auth.users (id,email) values ('${OWNER}','o@example.com'),('${MOD}','m@example.com'),('${V}','v@example.com')`);
  await fails(as('authenticated', ALICE, 'select public.bootstrap_owner($1)', [ALICE]));
  await fails(as('anon', '', 'select public.bootstrap_owner($1)', [ALICE]));
  await db.exec(`insert into auth.users (id,email,email_confirmed_at) values ('00000000-0000-0000-0000-0000000000f9','u@example.com',null)`);
  await fails(db.query('select public.bootstrap_owner($1)', ['00000000-0000-0000-0000-0000000000f9']));
  await db.query('select public.bootstrap_owner($1)', [OWNER]);
  await fails(db.query('select public.bootstrap_owner($1)', [ALICE]));
  assert.equal((await as('authenticated', OWNER, 'select public.my_role() r')).rows[0].r, 'owner');
});
test('roles: promotion rules, no self-promotion, owner immutable', async () => {
  await fails(as('authenticated', ALICE, "select public.set_user_role($1,'admin')", [ALICE]));
  await fails(as('authenticated', ALICE, "select public.set_user_role($1,'moderator')", [BOB]));
  await fails(as('authenticated', ADMIN, "select public.set_user_role($1,'admin')", [ALICE]));      // admins cannot create admins
  await fails(as('authenticated', ADMIN, "select public.set_user_role($1,'user')", [OWNER]));
  await fails(as('authenticated', OWNER, "select public.set_user_role($1,'user')", [OWNER]));
  await fails(as('authenticated', OWNER, "select public.set_user_role($1,'owner')", [ALICE]));
  await as('authenticated', ADMIN, "select public.set_user_role($1,'moderator')", [MOD]);
  assert.equal((await as('authenticated', MOD, 'select public.my_role() r')).rows[0].r, 'moderator');
  await fails(as('authenticated', MOD, "select public.set_user_role($1,'moderator')", [BOB]));
  await as('authenticated', OWNER, "select public.set_user_role($1,'admin')", [BOB]);
  await as('authenticated', OWNER, "select public.set_user_role($1,'user')", [BOB]);
  assert.equal((await as('authenticated', BOB, 'select public.is_admin() a')).rows[0].a, false);
  assert.equal((await as('authenticated', ALICE, 'select * from public.staff_roles')).rows.length, 0);
});
test('moderation: warnings, suspensions, bans, permissions and protection', async () => {
  await fails(as('authenticated', ALICE, "select public.moderate_user($1,'warning','spam')", [V]));
  await fails(as('authenticated', MOD, "select public.moderate_user($1,'ban','spam')", [V]));            // moderators cannot ban
  await fails(as('authenticated', MOD, "select public.moderate_user($1,'warning','spam')", [ADMIN]));     // nor touch staff above them
  await fails(as('authenticated', ADMIN, "select public.moderate_user($1,'ban','spam')", [OWNER]));
  await fails(as('authenticated', OWNER, "select public.moderate_user($1,'ban','spam')", [OWNER]));
  await fails(as('authenticated', MOD, "select public.moderate_user($1,'suspension','spam',null,null,2000)", [V]));
  await fails(as('authenticated', MOD, "select public.moderate_user($1,'warning','not_a_reason')", [V]));
  await as('authenticated', MOD, "select public.moderate_user($1,'warning','spam','be nice')", [V]);
  assert.equal((await as('authenticated', V, "select public.is_restricted() r")).rows[0].r, false);   // warning does not restrict
  await as('authenticated', MOD, "select public.moderate_user($1,'suspension','spam',null,null,24)", [V]);
  assert.equal((await as('authenticated', V, "select public.is_restricted() r")).rows[0].r, true);
  const mine = (await as('authenticated', V, 'select public.my_restriction() r')).rows[0].r;
  assert.equal(mine.kind, 'suspension'); assert.ok(!JSON.stringify(mine).includes(MOD));   // actor + internal notes are hidden
  // restricted users cannot write
  await fails(as('authenticated', V, "insert into public.scores (name, points, user_id) values ('v', 10, $1)", [V]));
  await fails(as('authenticated', V, "insert into public.riddles (question, answer, approved) values ('Banned Q','a',false)"));
  // expiry is automatic
  await db.exec(`update public.moderation_actions set expires_at = now() - interval '1 minute' where target_id='${V}' and kind='suspension'`);
  assert.equal((await as('authenticated', V, "select public.is_restricted() r")).rows[0].r, false);
  // staff who are restricted lose their powers
  await as('authenticated', ADMIN, "select public.moderate_user($1,'suspension','spam',null,null,1)", [MOD]);
  await fails(as('authenticated', MOD, "select public.moderate_user($1,'warning','spam')", [V]));
  await as('authenticated', ADMIN, 'select public.lift_restriction($1)', [MOD]);
  assert.equal((await as('authenticated', MOD, 'select public.my_role() r')).rows[0].r, 'moderator');
});
test('appeals: ban -> appeal -> review rules -> reversal; rate limits', async () => {
  await fails(as('authenticated', ALICE, "select public.submit_appeal('this is a long enough appeal message')"));   // nothing to appeal
  await as('authenticated', ADMIN, "select public.moderate_user($1,'ban','harassment')", [V]);
  await fails(as('authenticated', V, "select public.submit_appeal('short')"));
  const id = (await as('authenticated', V, "select public.submit_appeal('I believe this was a mistake, please look again.') id")).rows[0].id;
  await fails(as('authenticated', V, "select public.submit_appeal('I believe this was a mistake, please look again.')"));   // one open appeal
  await fails(as('authenticated', MOD, "select public.review_appeal($1,'approved')", [id]));        // moderators cannot decide bans
  await fails(as('authenticated', V, "select public.review_appeal($1,'approved')", [id]));
  await fails(as('authenticated', ADMIN, "select public.review_appeal($1,'approved')", [id]));       // not your own decision
  await as('authenticated', OWNER, "select public.review_appeal($1,'approved','ok')", [id]);
  assert.equal((await as('authenticated', V, "select public.is_restricted() r")).rows[0].r, false);
});
test('audit log: admins only, append-only, covers staff actions', async () => {
  assert.equal((await as('authenticated', ALICE, 'select * from public.audit_log')).rows.length, 0);
  assert.equal((await as('authenticated', MOD, 'select * from public.audit_log')).rows.length, 0);
  assert.ok((await as('authenticated', ADMIN, 'select * from public.audit_log')).rows.length >= 5);
  await fails(as('authenticated', ADMIN, 'update public.audit_log set action = $1', ['x']));
  await fails(as('authenticated', ADMIN, 'delete from public.audit_log'));
  await fails(db.query('delete from public.audit_log'));
  await fails(db.query('truncate public.audit_log'));
  await fails(as('anon', '', 'select * from public.audit_log'));
});
test('dashboard: only staff can list users; no emails are returned', async () => {
  await fails(as('authenticated', ALICE, 'select * from public.admin_list_users()'));
  await fails(as('authenticated', ALICE, 'select public.admin_overview()'));
  const r = await as('authenticated', MOD, 'select * from public.admin_list_users($1)', ['']);
  assert.ok(r.rows.length > 0); assert.ok(!JSON.stringify(r.rows).includes('@'));
});

// ---------------------------------------------------------------- locked daily answers
import { matchAnswer as jsMatch } from '../../progress.js';
const G1 = '00000000-0000-0000-0000-0000000000a1';   // guest-ish member who solves
const G2 = '00000000-0000-0000-0000-0000000000a2';   // member who only guesses wrong
async function seedLocked() {
  await db.exec(`delete from public.daily_solves; delete from public.scores; delete from public.daily_riddles; delete from public.riddles;`);
  await db.exec(`insert into auth.users (id,email) values ('${G1}','g1@example.com'),('${G2}','g2@example.com') on conflict do nothing`);
  const rows = [['What has keys but opens no locks?', 'A piano'], ['Q two?', 'Nowhere, survivors cannot be buried'], ['Q three?', 'The answer is a very long river of time'],
    ['Q four?', 'A small wooden boat on the sea'], ['Q five?', 'Tomorrow never comes for anyone'], ['Q six?', 'Short']];
  for (const [q, a] of rows) await db.query("insert into public.riddles (question, answer, difficulty, approved) values ($1,$2,'easy',true)", [q, a]);
}
const todayRow = async () => (await db.query(`select r.id, r.answer from public.riddles r where r.id = public.current_daily_id()`)).rows[0];

test('locked answers: server matching agrees with the client rules', async () => {
  const cases = [['piano', 'A piano'], ['the piano', 'A piano'], ['pianoo', 'A piano'], ['it is a piano', 'A piano'], ['guitar', 'A piano'],
    ['nowhere', 'Nowhere, survivors cannot be buried'], ['nowher', 'Nowhere, survivors cannot be buried'], ['x', 'A piano'], ['', 'A piano'],
    ['Clock!', 'a clock'], ['clok', 'a clock'], ['cat', 'cat'], ['cot', 'cat'], ['shadows', 'A shadow'], ['the wind blows', 'wind']];
  for (const [g, a] of cases) {
    const sql = (await db.query('select public.rf_match($1,$2) as m', [g, a])).rows[0].m;
    assert.equal(sql, jsMatch(g, a), `${g} vs ${a}`);
  }
});

test('locked answers: the public API cannot read answers at all', async () => {
  await seedLocked();
  for (const role of [['anon', ''], ['authenticated', G2], ['authenticated', ADMIN]]) {
    await fails(as(role[0], role[1], 'select answer from public.riddles'));
    await fails(as(role[0], role[1], 'select * from public.riddles'));
    await fails(as(role[0], role[1], "select id from public.riddles where answer ilike '%piano%'"));   // no search oracle either
  }
  assert.ok((await as('anon', '', 'select id, question from public.riddles')).rows.length === 6);
  const d = await as('anon', '', 'select * from public.daily_riddle()');
  assert.equal(d.rows.length, 1);
  assert.ok(!('answer' in d.rows[0]));
  await fails(as('authenticated', ALICE, 'select * from public.staff_riddles()'));
  await fails(as('anon', '', 'select * from public.staff_riddles()'));
  assert.equal((await as('authenticated', ADMIN, 'select * from public.staff_riddles()')).rows.length, 6);
});

test('locked answers: the Archive hides today, shows yesterday, unlocks by server date', async () => {
  await seedLocked();
  const today = await todayRow();
  const list = (await as('anon', '', 'select * from public.archive_riddles(null, null, null, 100, 0)')).rows;
  assert.equal(list.length, 6);
  const t = list.find((r) => r.id === today.id);
  assert.equal(t.locked, true); assert.equal(t.answer, null);
  assert.ok(list.filter((r) => r.id !== today.id).every((r) => r.locked === false && r.answer));
  assert.ok(!JSON.stringify(list).includes(today.answer), 'the locked answer is nowhere in the response');
  // searching for the locked answer finds nothing; the question still matches
  assert.equal((await as('anon', '', 'select * from public.archive_riddles($1)', [today.answer.slice(0, 5)])).rows.length, 0);
  assert.equal((await as('anon', '', 'select * from public.archive_riddles($1)', [t.question.slice(0, 8)])).rows.length, 1);
  // the next UTC day: the old pick becomes yesterday and unlocks, the new pick is locked
  const other = (await db.query('select id from public.riddles where id <> $1 order by id limit 1', [today.id])).rows[0].id;
  await db.exec(`update public.daily_riddles set day = day - 1`);
  await db.query("insert into public.daily_riddles (day, riddle_id) values ((now() at time zone 'utc')::date, $1)", [other]);
  const next = await todayRow();
  assert.equal(next.id, other);
  const after = (await as('anon', '', 'select * from public.archive_riddles(null, null, null, 100, 0)')).rows;
  assert.equal(after.find((r) => r.id === today.id).answer, today.answer);
  assert.equal(after.find((r) => r.id === next.id).answer, null);
  // filters keep working
  assert.ok((await as('anon', '', "select * from public.archive_riddles(null, 'easy', 'mcq')")).rows.length > 0);
});

test('locked answers: checking happens on the server; only correct answers earn points', async () => {
  await seedLocked();
  const today = await todayRow();
  const wrong = (await as('authenticated', G2, 'select public.check_daily_answer($1) r', ['definitely wrong'])).rows[0].r;
  assert.equal(wrong.result, null); assert.ok(!JSON.stringify(wrong).includes(today.answer));
  // no solve, no points (direct score inserts are refused)
  await fails(as('authenticated', G2, `insert into public.scores (name, points, user_id, riddle_id) values ('g2', 10, $1, ${today.id})`, [G2]));
  await fails(as('authenticated', G1, `insert into public.scores (name, points, user_id, riddle_id) values ('g1', 10, $1, ${today.id})`, [G1]));
  // a guest can check but nothing is recorded
  const guest = (await as('anon', '', 'select public.check_daily_answer($1) r', [today.answer])).rows[0].r;
  assert.equal(guest.result, 'exact');
  assert.equal((await db.query('select count(*)::int n from public.daily_solves')).rows[0].n, 0);
  // the member solves it
  const ok = (await as('authenticated', G1, 'select public.check_daily_answer($1) r', [today.answer.toLowerCase()])).rows[0].r;
  assert.equal(ok.result, 'exact');
  await as('authenticated', G1, `insert into public.scores (name, points, user_id, riddle_id) values ('g1', 10, $1, ${today.id})`, [G1]);
  // a solve of a different riddle does not let you post for today's
  const other = (await db.query('select id from public.riddles where id <> $1 limit 1', [today.id])).rows[0].id;
  await fails(as('authenticated', G2, `insert into public.scores (name, points, user_id, riddle_id) values ('g2', 10, $1, ${other})`, [G2]));
  // restricted members do not earn solves
  await db.exec(`insert into public.moderation_actions (target_id, actor_id, kind, reason_code) values ('${G2}', '${ADMIN}', 'ban', 'spam')`);
  await as('authenticated', G2, 'select public.check_daily_answer($1) r', [today.answer]);
  assert.equal((await db.query('select count(*)::int n from public.daily_solves where user_id=$1', [G2])).rows[0].n, 0);
  await db.exec(`update public.moderation_actions set status='reversed' where target_id='${G2}'`);
});

test('locked answers: multiple choice is built on the server and the right option has no tell', async () => {
  await seedLocked();
  // make today's riddle a long-answer one
  await db.exec(`delete from public.daily_riddles`);
  const long = (await db.query(`select id, answer from public.riddles where mcq_answer order by id limit 1`)).rows[0];
  await db.query('insert into public.daily_riddles (day, riddle_id) values ((now() at time zone \'utc\')::date, $1)', [long.id]);
  const a = (await as('anon', '', 'select public.daily_choices() c')).rows[0].c;
  const b = (await as('anon', '', 'select public.daily_choices() c')).rows[0].c;
  assert.deepEqual(a, b);                      // stable for the whole day
  assert.equal(a.length, 4); assert.ok(a.includes(long.answer));
  assert.equal((await as('anon', '', "select public.check_daily_answer($1, 'choice') r", [a.find((x) => x !== long.answer)])).rows[0].r.result, null);
  assert.equal((await as('anon', '', "select public.check_daily_answer($1, 'choice') r", [long.answer])).rows[0].r.result, 'exact');
});
