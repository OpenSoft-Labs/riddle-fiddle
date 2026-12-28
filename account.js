// Shared account module: Supabase client, auth helpers and progress sync.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { readGuestSolved, withPoints, mergeSolved, defaultDisplayName } from './progress.js';

export const SUPABASE_URL = 'https://kvnadhknocxbcbiyobil.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt2bmFkaGtub2N4YmNiaXlvYmlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgyMTgwNzAsImV4cCI6MjExMzc5NDA3MH0.TOhkJGIEFTQ80AosYDTMdACmE2TIE1ysoJWUarzE6yg';

// The anon key is public by design; Row Level Security protects the data.
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

export const redirectUrl = () => new URL('account.html', location.href).href;

export async function getUser() {
  const { data: { session } } = await supabase.auth.getSession();
  return session ? session.user : null;
}

// ----- auth -----
export const signUp = (email, password, displayName) => supabase.auth.signUp({
  email, password,
  options: { emailRedirectTo: redirectUrl(), data: { display_name: (displayName || '').slice(0, 20) } },
});
export const logIn = (email, password) => supabase.auth.signInWithPassword({ email, password });
export const logOut = () => supabase.auth.signOut();
export const resendVerification = (email) => supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectUrl() } });
export const sendPasswordReset = (email) => supabase.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl() });
export const setNewPassword = (password) => supabase.auth.updateUser({ password });

// ----- admin (UI hint only; the database enforces it with RLS via is_admin()) -----
export async function isAdmin() {
  const { data, error } = await supabase.rpc('is_admin');
  return !error && data === true;
}

// ----- progress -----
/** Load this member's progress, first merging any guest progress stored on this device. */
export async function loadProgress(user) {
  const guest = readGuestSolved(localStorage);
  let incoming = {};
  const ids = [...new Set(Object.values(guest).map((v) => v.id))];
  if (ids.length) {
    const { data } = await supabase.from('riddles').select('id,difficulty').in('id', ids);
    const byId = Object.fromEntries((data || []).map((r) => [r.id, r.difficulty]));
    incoming = withPoints(guest, byId);
  }
  const name = user.user_metadata?.display_name || defaultDisplayName(user.email);
  const { data, error } = await supabase.rpc('merge_progress', { p_solved: incoming, p_display_name: name });
  if (error) throw error;
  return data; // { user_id, display_name, solved, updated_at }
}

/** Record one solved day for the signed-in member (existing days are never overwritten). */
export async function recordSolve(day, riddleId, pts, displayName) {
  const { data, error } = await supabase.rpc('merge_progress', {
    p_solved: { [day]: { id: riddleId, pts } }, p_display_name: displayName,
  });
  if (error) throw error;
  return data;
}

export async function saveDisplayName(userId, name) {
  return supabase.from('user_progress').update({ display_name: name.slice(0, 20), updated_at: new Date().toISOString() }).eq('user_id', userId);
}

// ----- avatar (public profile) -----
export async function getProfile(userId) {
  const { data } = await supabase.from('profiles').select('avatar,custom_avatar_path').eq('user_id', userId).maybeSingle();
  return data || null;
}
export async function saveAvatar(userId, avatar) {
  return supabase.from('profiles').upsert({ user_id: userId, avatar, updated_at: new Date().toISOString() });
}

// ----- custom avatar uploads (moderated) -----
export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

async function functionError(error) {
  try { const j = await error.context.json(); return j.error || 'server_error'; } catch { return 'server_error'; }
}
/** Upload to the private bucket, then ask the server to validate it and queue it for approval. */
export async function uploadAvatar(userId, file) {
  // Client checks are only for quick feedback: the bucket limits and the Edge Function check everything again.
  if (!AVATAR_TYPES.includes(file.type)) return { error: 'bad_type' };
  if (file.size > AVATAR_MAX_BYTES) return { error: 'too_large' };
  const path = `${userId}/${crypto.randomUUID()}`;
  const up = await supabase.storage.from('avatar-uploads').upload(path, file, { contentType: file.type, upsert: false });
  if (up.error) return { error: 'upload_failed' };
  const { data, error } = await supabase.functions.invoke('avatars', { body: { action: 'submit', path } });
  if (error) return { error: await functionError(error) };
  return { data };
}
export async function latestSubmission(userId) {
  const { data } = await supabase.from('avatar_submissions').select('id,status,reason,created_at')
    .eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data || null;
}

// ----- avatar moderation (admins) -----
export async function listSubmissions() {
  const { data, error } = await supabase.from('avatar_submissions')
    .select('id,user_id,display_name,status,reason,created_at,reviewed_at').order('created_at', { ascending: false }).limit(40);
  if (error) throw error;
  return data || [];
}
export async function previewUrl(sub) {
  const { data } = await supabase.storage.from('avatar-pending').createSignedUrl(`${sub.user_id}/${sub.id}.webp`, 300);
  return data ? data.signedUrl : null;
}
export async function reviewAvatar(id, approve, reason) {
  const { data, error } = await supabase.functions.invoke('avatars', { body: { action: 'review', id, approve, reason: reason || undefined } });
  return error ? { error: await functionError(error) } : { data };
}

export { mergeSolved };
