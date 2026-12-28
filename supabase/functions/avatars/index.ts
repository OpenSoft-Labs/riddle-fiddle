// Edge Function "avatars": the only trusted code path for custom avatars.
//   { action: "submit", path }                    member: validate + re-encode an uploaded file, queue it for approval
//   { action: "review", id, approve, reason? }    admin: approve (publish) or reject (delete) a pending submission
// The service-role key is injected by Supabase at runtime (SUPABASE_SERVICE_ROLE_KEY); it is never in the repo or the browser.
import { createClient } from 'npm:@supabase/supabase-js@2';
import * as magick from 'npm:@imagemagick/magick-wasm@0.0.30';
import { processAvatar, ImageError, MAX_BYTES } from './image.js';

await magick.initializeImageMagick(
  await Deno.readFile(new URL('magick.wasm', import.meta.resolve('npm:@imagemagick/magick-wasm@0.0.30'))),
);

const URL_ = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? 'https://riddle-diddle-preview.vercel.app')
  .split(',').map((s) => s.trim()).filter(Boolean);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const cors = (req: Request) => {
  const o = req.headers.get('Origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
};
const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const dbError = (msg: string): [number, string] => {
  if (msg.includes('already_pending')) return [409, 'already_pending'];
  if (msg.includes('rate_limited')) return [429, 'rate_limited'];
  if (msg.includes('not_found')) return [404, 'not_found'];
  if (msg.includes('already_reviewed')) return [409, 'already_reviewed'];
  if (msg.includes('not_admin')) return [403, 'forbidden'];
  return [500, 'server_error'];
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return json(req, 405, { error: 'method_not_allowed' });

  // ---- who is calling? (verified by Supabase Auth, never taken from the request body)
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: auth } = token ? await admin.auth.getUser(token) : { data: { user: null } };
  const user = auth?.user;
  if (!user) return json(req, 401, { error: 'not_signed_in' });

  let body: any;
  try { body = await req.json(); } catch { return json(req, 400, { error: 'bad_request' }); }

  // ================================================================ submit
  if (body?.action === 'submit') {
    const path = String(body.path ?? '');
    if (!path.startsWith(user.id + '/') || !UUID.test(path.slice(user.id.length + 1))) return json(req, 400, { error: 'bad_path' });

    const quota = await admin.rpc('avatar_check_quota', { p_user: user.id });
    if (quota.error) { const [s, e] = dbError(quota.error.message); await admin.storage.from('avatar-uploads').remove([path]); return json(req, s, { error: e }); }

    const dl = await admin.storage.from('avatar-uploads').download(path);
    if (dl.error || !dl.data) return json(req, 404, { error: 'upload_not_found' });
    let processed!: { webp: Uint8Array };
    try {
      const bytes = new Uint8Array(await dl.data.arrayBuffer());
      if (bytes.length > MAX_BYTES) throw new ImageError('too_large', 'Image is larger than 2 MB');
      processed = processAvatar(magick, bytes);
    } catch (e) {
      await admin.storage.from('avatar-uploads').remove([path]);
      if (e instanceof ImageError) return json(req, 422, { error: e.code, message: e.message });
      return json(req, 500, { error: 'server_error' });
    }
    await admin.storage.from('avatar-uploads').remove([path]);          // the raw file is never kept

    const id = crypto.randomUUID();
    const pendingPath = `${user.id}/${id}.webp`;
    const up = await admin.storage.from('avatar-pending').upload(pendingPath, processed.webp, { contentType: 'image/webp', upsert: false });
    if (up.error) return json(req, 500, { error: 'server_error' });

    const { data: prog } = await admin.from('user_progress').select('display_name').eq('user_id', user.id).maybeSingle();
    const sub = await admin.rpc('avatar_submit', { p_user: user.id, p_display_name: prog?.display_name ?? '', p_id: id });
    if (sub.error) { await admin.storage.from('avatar-pending').remove([pendingPath]); const [s, e] = dbError(sub.error.message); return json(req, s, { error: e }); }
    return json(req, 200, { ok: true, id, status: 'pending' });
  }

  // ================================================================ review (admins only)
  if (body?.action === 'review') {
    // The admin check runs as the caller, so it is the same database rule the rest of the site uses.
    const asCaller = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
    });
    const isAdmin = await asCaller.rpc('is_admin');
    if (isAdmin.error || isAdmin.data !== true) return json(req, 403, { error: 'forbidden' });

    const id = String(body.id ?? '');
    if (!UUID.test(id)) return json(req, 400, { error: 'bad_id' });
    const approve = body.approve === true;
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : null;

    const { data: sub } = await admin.from('avatar_submissions').select('user_id,status').eq('id', id).maybeSingle();
    if (!sub) return json(req, 404, { error: 'not_found' });
    if (sub.status !== 'pending') return json(req, 409, { error: 'already_reviewed' });
    const name = `${sub.user_id}/${id}.webp`;

    let published = false;
    if (approve) {
      const img = await admin.storage.from('avatar-pending').download(name);
      if (img.error || !img.data) return json(req, 410, { error: 'image_missing' });
      const pub = await admin.storage.from('avatars').upload(name, img.data, { contentType: 'image/webp', upsert: false });
      if (pub.error) return json(req, 500, { error: 'server_error' });
      published = true;
    }
    const r = await admin.rpc('avatar_review', { p_id: id, p_admin: user.id, p_approve: approve, p_reason: reason });
    if (r.error) {
      if (published) await admin.storage.from('avatars').remove([name]);
      const [s, e] = dbError(r.error.message);
      return json(req, s, { error: e });
    }
    await admin.storage.from('avatar-pending').remove([name]);           // rejected or approved: the pending copy goes away
    const old = r.data?.old_public_path;
    if (approve && old && old !== name) await admin.storage.from('avatars').remove([old]);
    return json(req, 200, { ok: true, status: approve ? 'approved' : 'rejected' });
  }

  return json(req, 400, { error: 'unknown_action' });
});
