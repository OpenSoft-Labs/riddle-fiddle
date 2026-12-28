export async function writeAvatar(supabase, userId, avatar) {
  // PostgREST merge-upsert also updates user_id, which is intentionally protected.
  const fields = { avatar, updated_at: new Date().toISOString() };
  const update = () => supabase.from('profiles').update(fields).eq('user_id', userId).select('avatar').maybeSingle();
  const result = await update();
  if (result.error || result.data) return result;
  const created = await supabase.from('profiles').insert({ user_id: userId, ...fields });
  return created.error?.code === '23505' ? update() : created;
}

export async function functionError(error) {
  try { const j = await error.context.json(); return j.error || 'server_error'; } catch { return 'server_error'; }
}

export async function submitReview(supabase, id, approve, reason) {
  const body = { action: 'review', id, approve, reason: reason || undefined };
  const expected = approve ? 'approved' : 'rejected';
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await supabase.functions.invoke('avatars', { body })
      .catch(error => ({ error }));
    if (!error) return { data };
    const status = error.context?.status;
    if (status === 401 && !attempt) {
      if ((await supabase.auth.refreshSession()).error) return { error: 'session' };
      continue;
    }
    if (status && status < 500 && status !== 409) return { error: await functionError(error) };
    // A lost response may hide a completed decision. Never replay a settled review.
    await new Promise(resolve => setTimeout(resolve, 900));
    const check = await supabase.from('avatar_submissions').select('status').eq('id', id).maybeSingle();
    if (!check.data) return { error: 'unconfirmed' };
    if (check.data.status === expected) return { data: check.data };
    if (check.data.status !== 'pending') return { error: 'already_reviewed' };
    if (status === 409) return { error: 'already_reviewed' };
  }
  return { error: 'unconfirmed' };
}
