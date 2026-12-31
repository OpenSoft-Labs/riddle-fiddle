// Role + restriction helpers. The server (RLS + SECURITY DEFINER functions) is authoritative; this only drives the UI.
import { supabase } from './account.js';

export const REASONS = {
  spam: 'Spam', harassment: 'Harassment', inappropriate_content: 'Inappropriate content',
  repeated_violations: 'Repeated rule violations', cheating: 'Cheating or leaderboard manipulation',
  abusive_submissions: 'Abusive community submissions', other: 'Other',
};

export const ROLE_INFO = {
  owner: 'Full control. Cannot be demoted or banned.',
  admin: 'Manage users, bans, riddles, submissions and avatars; appoint or remove moderators.',
  moderator: 'Review reports, submissions and avatars; issue warnings and temporary suspensions.',
  user: 'Solve riddles, submit riddles, use the leaderboard and manage their own profile.',
};

export async function myRole() {
  const { data, error } = await supabase.rpc('my_role');
  return error ? null : data;
}
export async function myRestriction() {
  const { data, error } = await supabase.rpc('my_restriction');
  return error ? null : data;
}
/** Send a restricted member to the restriction page. Enforcement itself is server-side. */
export async function redirectIfRestricted() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return false;
  const r = await myRestriction();
  if (r && r.kind !== 'warning') { location.replace('restricted.html'); return true; }
  return false;
}
export const reasonLabel = (c) => REASONS[c] || c;
