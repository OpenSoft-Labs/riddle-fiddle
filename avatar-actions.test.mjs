import test from 'node:test';
import assert from 'node:assert/strict';
import { writeAvatar, submitReview } from './avatar-actions.js';

for (const mode of ['existing','new','race']) {
  test('profile writes only permitted columns: '+mode, async () => {
    let updates = 0, inserts = 0;
    const db = {
      from(table) { assert.equal(table,'profiles'); return this; },
      update(fields) { assert.deepEqual(Object.keys(fields),['avatar','updated_at']); updates++; return this; },
      eq(k,v) { assert.deepEqual([k,v],['user_id','owner']); return this; },
      select() { return this; },
      maybeSingle() { return { data: mode === 'existing' || updates > 1 ? {} : null }; },
      insert(fields) { assert.equal(fields.user_id,'owner'); inserts++; return mode === 'race' ? {error:{code:'23505'}} : {}; }
    };
    assert.ok(!(await writeAvatar(db,'owner','ceocat:coral')).error);
    assert.equal(updates,mode === 'race' ? 2 : 1);
    assert.equal(inserts,mode === 'existing' ? 0 : 1);
  });
}
for (const status of ['pending','approved','rejected',null]) {
  test('lost approval response with status '+status, async () => {
    let calls = 0;
    const db = {
      functions: { invoke: async () => ++calls === 1 ? {error:new Error('offline')} : {data:{status:'approved'}} },
      from() { return this; }, select() { return this; }, eq() { return this; },
      maybeSingle() { return {data:status ? {status} : null}; }
    };
    const result = await submitReview(db,'one',true,'');
    assert.equal(calls,status === 'pending' ? 2 : 1);
    assert.equal(result.error,status === 'rejected' ? 'already_reviewed' : !status ? 'unconfirmed' : undefined);
  });
}
test('expired session refreshes once and retains the rejection reason', async () => {
  let count = 0;
  const db = { auth:{refreshSession:async()=>{ count++; return {}; }},
    functions:{invoke:async (_, {body})=>{
      assert.deepEqual(body,{action:'review',id:'one',approve:false,reason:'test'});
      return count ? {data:{status:'rejected'}} : {error:{context:{status:401}}};
    }} };
  assert.equal((await submitReview(db,'one',false,'test')).data.status,'rejected');
  assert.equal(count,1);
});
