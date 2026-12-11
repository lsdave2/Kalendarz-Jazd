import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {admin,asUser,client,fresh,lesson,outsider,rpc,save} from './harness.mjs';
import {packSnapshot,restoreSnapshot} from '../scripts/snapshot.mjs';

const db=await fresh(),kasia=randomUUID(),hania=randomUUID();
await db.query("insert into auth.users values ($1,'kasia@example.invalid'),($2,'hania@example.invalid')",[kasia,hania]);
await db.query("insert into horsebook.instructor_members values ($1,'kasia','Kasia'),($2,'hania','Hania')",[kasia,hania]);
after(()=>db.close());

const queue=()=>rpc(db,'hb_lesson_proposals',{});
const calendar=()=>rpc(db,'hb_calendar',{p_from:'2020-03-01',p_to:'2020-04-04'});
const submit=(change,revision=null,proposalRevision=null,op=randomUUID())=>rpc(db,'hb_submit_lesson_proposal',{
  p_operation_id:op,p_expected_revision:revision,p_change:change,p_expected_proposal_revision:proposalRevision,
});
const draft=(live)=>rpc(db,'hb_lesson_proposal_draft',{p_lesson_id:live.id,p_expected_revision:live.revision});
const decide=(row,accept,op=randomUUID())=>rpc(db,'hb_decide_lesson_proposal',{
  p_operation_id:op,p_proposal_id:row.id,p_expected_revision:row.revision,p_accept:accept,
});

test('instructors share a grouped draft and an admin approval preserves existing billing and attendance',async()=>{
  await asUser(db,admin);
  const c=await client(db,'Existing client');
  const rider={id:randomUUID(),client_id:c.id,billing_mode:'package',cash_amount:165,attendance:'attended'};
  const original=await save(db,lesson(c.id,{notes:'Original note',bookings:[rider]}));
  await asUser(db,kasia);
  assert.equal((await rpc(db,'hb_health',{})).instructor_name,'Kasia');
  const refs=await rpc(db,'hb_instructor_references',{});
  assert.deepEqual(refs.clients,[{id:c.id,name:'Existing client',archived:false}]);
  await assert.rejects(rpc(db,'hb_references',{}),{code:'42501'});
  await assert.rejects(rpc(db,'hb_finances',{p_from:'2020-03-01',p_to:'2020-04-04'}),{code:'42501'});
  await assert.rejects(save(db,original,original.revision),{code:'42501'});
  const firstDraft=await draft(original),request=randomUUID();
  firstDraft.lesson.duration_minutes=90;
  firstDraft.lesson.bookings[0].billing_mode='cash';
  firstDraft.lesson.bookings[0].cash_amount=0;
  const first=await submit(firstDraft.lesson,original.revision,null,request);
  assert.deepEqual(await submit(firstDraft.lesson,original.revision,null,request),first);
  await asUser(db,hania);
  const secondDraft=await draft(original);
  assert.equal(secondDraft.lesson.duration_minutes,90);
  await submit({...secondDraft.lesson,date:'2020-04-01',notes:'Hania note'},original.revision,secondDraft.proposal_revision);
  await submit({id:original.id,start_minute:750},original.revision);
  await assert.rejects(submit(secondDraft.lesson,original.revision,secondDraft.proposal_revision),{code:'40001'});
  assert.equal((await calendar()).lessons.find(x=>x.id===original.id).start_minute,600);
  const [proposal]=await queue();
  assert.equal((await queue()).length,1);
  assert.deepEqual(proposal.submitters,['Hania','Kasia']);
  assert.equal(proposal.before.notes,'Original note');
  assert.equal(proposal.after.date,'2020-04-01');
  assert.equal(proposal.after.start_minute,750);
  assert.equal(proposal.after.duration_minutes,90);
  assert.equal(proposal.after.notes,'Hania note');
  assert.ok(!('cash_amount' in proposal.after.bookings[0]));
  await assert.rejects(decide(proposal,true),{code:'42501'});
  await asUser(db,admin);
  const approval=randomUUID();
  assert.deepEqual(await decide(proposal,true,approval),{accepted:true});
  assert.deepEqual(await decide(proposal,true,approval),{accepted:true});
  assert.deepEqual(await queue(),[]);
  const applied=(await calendar()).lessons.find(x=>x.id===original.id);
  assert.equal(applied.date,'2020-04-01');
  assert.equal(applied.start_minute,750);
  assert.equal(applied.duration_minutes,90);
  assert.equal(applied.notes,'Hania note');
  assert.equal(applied.bookings[0].billing_mode,'package');
  assert.equal(applied.bookings[0].cash_amount,165);
  assert.equal(applied.bookings[0].attendance,'attended');
});

test('new lesson proposals create records only on approval and survive snapshot restore',async()=>{
  await asUser(db,kasia);
  const rider={id:randomUUID(),client_name:'New rider'};
  const pending=lesson(null,{bookings:[rider]});
  await submit(pending);
  assert.equal((await rpc(db,'hb_instructor_references',{})).clients.some(x=>x.name===rider.client_name),false);
  assert.equal((await calendar()).lessons.some(x=>x.id===pending.id),false);
  await asUser(db,admin);
  const [row]=await queue(),snapshot=await rpc(db,'hb_export_snapshot',{});
  assert.equal(packSnapshot(snapshot).manifest.counts.lesson_proposals,1);
  const restored=await fresh();
  try {
    await restored.transaction(tx=>restoreSnapshot(tx,snapshot));
    await asUser(restored,admin);
    assert.deepEqual(await rpc(restored,'hb_lesson_proposals',{}),[row]);
  }finally{await restored.close();}
  await decide(row,true);
  const saved=(await calendar()).lessons.find(x=>x.id===pending.id);
  assert.equal(saved.bookings[0].client_name,'New rider');
  assert.equal(saved.bookings[0].billing_mode,'cash');
});

test('stale proposals cannot overwrite admin changes, and rejection leaves the lesson alone',async()=>{
  await asUser(db,admin);
  const c=await client(db,'Other client');
  const input=lesson(c.id);
  const original=await save(db,input);
  await asUser(db,kasia);
  await submit({id:original.id,status:'cancelled'},original.revision);
  const [row]=await queue();
  await asUser(db,admin);
  const edited=await save(db,{...input,notes:'New admin notes'},original.revision);
  assert.equal((await queue())[0].stale,true);
  await assert.rejects(decide(row,true),{code:'HB002'});
  await decide(row,false);
  const actual=(await calendar()).lessons.find(x=>x.id===edited.id);
  assert.equal(actual.status,'scheduled');
  assert.equal(actual.notes,'New admin notes');
  assert.deepEqual(await queue(),[]);
  await asUser(db,outsider);
  await assert.rejects(queue(),{code:'42501'});
  await assert.rejects(submit({id:actual.id,start_minute:660},actual.revision),{code:'42501'});
  await asUser(db,null,'anon');
  assert.equal(await rpc(db,'hb_resolve_login_email',{p_identifier:'  KASIA '}),'kasia@example.invalid');
  assert.equal(await rpc(db,'hb_resolve_login_email',{p_identifier:'hania'}),'hania@example.invalid');
  assert.equal((await rpc(db,'hb_health',{})).proposal_count,null);
  await assert.rejects(queue(),{code:'42501'});
});
