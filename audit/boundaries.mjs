import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/db.ts';
import {Secrets} from '../src/secrets.ts';
import {ChatFollowUps} from '../src/chat-follow-ups.ts';
import {untilAborted} from '../src/abort.ts';
import {Routines} from '../src/routines/routines.ts';
import {Triggers} from '../src/triggers/triggers.ts';
import {EventSchedule} from '../src/triggers/event.ts';

for(const block of [false,true]){
  const a=new AbortController(), job=Promise.withResolvers();
  if(block)a.signal.addEventListener('abort',e=>e.stopImmediatePropagation());
  const result=untilAborted(a.signal,job.promise).then(x=>x,e=>e.name);
  a.abort();
  assert.equal(a.signal.reason.name,'AbortError');
  job.resolve('resolved');
  assert.equal(await result,block?'resolved':'AbortError');
  console.log('C4 propagation stopped',block,'wrapper',await result);
}
const dir=mkdtempSync(join(tmpdir(),'orbit-final-'));
const secrets=new Secrets({});
const db=openDatabase(join(dir,'data.sqlite'));
try{
  const queue=new ChatFollowUps(db,'owner',secrets);
  assert.equal(queue.enqueue('s',{id:'m',text:'A'}),true);
  const review=()=>queue.reviewForMove().messages[0];
  const old=review();
  assert.equal(queue.edit('s','m','B',old.revision),'saved');
  assert.equal(queue.cancelForMove(old),false);
  assert.equal(queue.retire(['other','s'],'op'),'s');
  assert.equal(queue.enqueue('other',{id:'ok',text:'open'}),true);
  assert.equal(queue.edit('s','m','A',review().revision),'saved');
  assert.equal(queue.cancelForMove(old),true);
  assert.deepEqual(queue.view('s').messages,[]);
  console.log('F3 original review refused at B, accepted after returning to A');

  let failed=true,n=0;
  const routines=new Routines({db,secrets,logger:{error(m){throw Error(m)}},engine:{
    createSession(){return 'new'+(++n)},post(){if(failed)throw Error('synthetic refusal');return 'started'}
  }});
  const triggers=new Triggers({db,routines,secrets});
  const schedule=EventSchedule.parse({kind:'event',source:{kind:'webhook'},maxRunsPerHour:1,
    filter:[{path:'type',op:'is',value:'test'}]});
  const run=(year,skips)=>{
    const start=Date.UTC(year,0,1);
    const {id}=routines.create({title:'X',prompt:'X',schedule},new Date(start));
    const send=(key,dt)=>triggers.ingest(id,{source:'webhook',dedupeKey:key,type:'test',payload:{}},new Date(start+dt));
    const counts=()=>['trigger_seen','routine_runs','trigger_events'].map(t=>db.prepare('SELECT COUNT(*) FROM '+t+' WHERE routine_id=?').pluck().get(id));
    failed=true;
    assert.throws(()=>send('first',0),/synthetic refusal/);
    assert.deepEqual(counts(),[0,0,0]);
    failed=false;
    assert.equal(send('first',1),'matched');
    assert.deepEqual(counts(),year===10000?[0,1,1]:[1,1,1]);
    for(let i=0;i<skips;i++)assert.equal(triggers.ingest(id,{source:'webhook',dedupeKey:'other'+i,type:'skip',payload:{}},new Date(start+2+i)),'filtered');
    const outcome=send(skips?'fresh':'first',2+skips);
    console.log(skips?'T2':'T1 T2',year,skips,'skips',outcome,counts());
    assert.equal(outcome,year===10000?'matched':skips?'rate_limited':'duplicate');
    assert.equal(counts()[1],year===10000?2:1);
  };
  for(const skips of [0,201])for(const year of [9999,10000])run(year,skips);
}finally{
  db.close();
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
