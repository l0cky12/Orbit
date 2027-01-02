import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/db.ts';
import {Secrets} from '../src/secrets.ts';
import {EventLog} from '../src/events.ts';
import {fold,nextStep} from '../src/session.ts';
import {ChatFollowUps} from '../src/chat-follow-ups.ts';
import {Capacity} from '../src/task-capacity.ts';
import {CallWords} from '../src/voice-calls/words.ts';
import {Routines} from '../src/routines/routines.ts';
import {Triggers} from '../src/triggers/triggers.ts';
import {EventSchedule} from '../src/triggers/event.ts';
import {slotsAt} from '../src/routines/schedule.ts';
import {Dictionary,Words} from '../src/voice/dictionary.ts';
import {withWords,readWords} from '../app/src/core/voice/dictionary.ts';
import {Queues} from '../packages/cloud-control-plane/src/queue.ts';
import {sseReader} from '../apps/mobile/src/api/sse.ts';
import {decide} from '../infra/update-worker/src/decide.ts';
import {Chart} from '../src/pages/blocks.ts';
import {Transcript} from '../src/meet/transcript.ts';
import {breakdown,summarizeGroups,usageWeek} from '../app/src/core/usage.ts';
import {alertFor} from '../src/notifications/alerts.ts';
import {cut} from '../src/output.ts';
import {MemoryStore} from '../src/memory.ts';
import {Inbox} from '../src/multi-agent/inbox.ts';
import {createTables} from '../src/multi-agent/schema.ts';
import {Lanes} from '../src/multi-agent/lanes.ts';
import {Store} from '../packages/cloud-control-plane/src/store.ts';
import {PageStore} from '../src/pages/store.ts';
import {untilAborted} from '../src/abort.ts';
const temp=mkdtempSync(join(tmpdir(),'orbit-check-'));
const path=join(temp,'test.sqlite');
const secrets=new Secrets({});
const made={kind:'session_created',title:'x',origin:{kind:'chat'}};
const turn={kind:'turn_started',turnId:'t',text:'a',context:''};
const ended={kind:'turn_ended',turnId:'t',status:'completed',reason:''};
const eq=assert.deepEqual;
const t=new Date('2026-01-01T00:00:00Z');
let db=openDatabase(path);
try {
  eq(db.pragma('user_version',{simple:true}),14);
  const words=new CallWords(db,join(temp,'words.sqlite'));
  const log=new EventLog(db,secrets,words);
  log.append('s',[made]);
  assert.throws(()=>log.append('s',[turn,turn]),/UNIQUE/);
  eq(log.read('s').length,1);
  for(const sql of ["DELETE FROM events","UPDATE events SET kind='test'"])
    assert.throws(()=>db.exec(sql),/append-only/);
  log.append('s',[turn,ended]);
  log.append('s',[{kind:'chat_pending',turnId:'b',text:'hi'}]);
  const size=()=>db.prepare('SELECT count(*) FROM chat_pending').pluck().get();
  eq(size(),1);
  log.append('s',[{kind:'chat_cancel',turnId:'b'}]);
  eq(size(),0);
  log.append('c',[{...made,origin:{kind:'call',parentSessionId:'s'}}]);
  log.append('c',[{...turn,text:'sample',context:'memo',voiceCall:'standard'}]);
  eq(log.read('c').at(-1).text,'sample');
  eq(log.readAll(0,100).at(-1).text,'');
  eq(log.readChat('s').filter(e=>e.task).length,0);
  words.forget('c');
  eq(log.read('c').at(-1).text,'');
  const view=events=>{
    const {turn,lastTurn,origin,title,selection}=fold(events);
    return [turn?.turnId,lastTurn,origin,title,selection,events.at(-1).seq];
  };
  for(let i=0;i<20;i++){
    for (const event of [turn,ended]) {
      log.append('s',[{...event,turnId:String(i)}]);
      eq(view(log.readForView('s')),view(log.read('s')));
    }
  }
  db.close();
  db=openDatabase(path);
  eq(new EventLog(db,secrets).read('s').length,45);
  eq(db.pragma('integrity_check',{simple:true}),'ok');
  console.log('D1 E1 E2 E3 E4 V3 migration, rollback, triggers, 40 prefixes, reopen OK');
  const memory=new MemoryStore(db,secrets,8000);
  for(const [i,scope] of ['a','b',null].entries()){
    memory.save({text:'I like tea'},{sessionId:'s',callId:String(i),scope});
    eq(memory.list().length,[1,2,1][i]);
  }
  eq(memory.list('c').length,1);
  console.log('L1 memory scope promotion OK');
  const pages=new PageStore(db,secrets);
  const draft={title:'My page',content:'one'}, src={sessionId:'s',callId:'a'};
  const first=pages.create(draft,src);
  eq(pages.create(draft,src),first);
  const change={...draft,content:'two'}, second={...src,callId:'b'};
  const result=pages.edit(first.id,1,change,second);
  eq(pages.edit(first.id,1,change,second),result);
  assert.throws(()=>pages.edit(first.id,1,draft,{...src,callId:'c'}),/version/);
  eq(pages.get(first.id,1),first);
  eq(pages.revisions(first.id).map(p=>p.version),[2,1]);
  console.log('P2 page replay and stale write OK');
  createTables(db);
  const inbox=new Inbox(db,secrets);
  for(const [kind,limit] of [['hops',6],['spawns',20]]){
    for(let i=0;i<limit+2;i++)eq(inbox.spend('chain',kind),i<limit);
  }
  const item={sessionId:'seat',chainId:'x',kind:'room',ref:'msg',wakes:true,dedupeKey:'msg1',text:'x'};
  db.exec("INSERT INTO room_routes VALUES ('msg','room')");
  inbox.put(item);inbox.put(item);
  inbox.put({...item,kind:'teammate',ref:undefined,dedupeKey:'msg2'});
  eq(inbox.load('seat'),2);eq(inbox.nextWake('seat'),null);
  eq(inbox.resolveRoom('msg','deliver',new Set(['seat'])),1);
  db.exec("DELETE FROM room_routes WHERE message_id='msg'");
  eq(inbox.nextWake('seat').text,'deliver');
  db.exec("INSERT INTO room_members(room_id,agent_id,session_id,position) VALUES ('room','bot','seat',0)");
  let lane=0;
  const lanes=new Lanes({db,inbox,cards:()=>({sessions:new Set()}),turns:{isRunning:()=>true},
    engine:{createSession:()=>String(++lane)}});
  for(let i=0;i<5;i++)lanes.pick({id:'room',title:'X'},'bot');
  eq(lanes.of('room','bot').length,3);
  for(const s of lanes.of('room','bot')){
    lanes.sawUpTo(s,5);lanes.sawUpTo(s,1);
    eq(db.prepare('SELECT seen_seq FROM room_seats WHERE session_id=?').pluck().get(s),5);
  }
  console.log('I1 I2 I3 budget, FIFO route barrier, lane count and watermark OK');
  const cloudPath=join(temp,'cloud.sqlite');
  const cloud=new Store(cloudPath,'test'),other=new Store(cloudPath,'test');
  try {
    const {id}=cloud.addAccount('fixture@example.invalid','fixture');
    const home=cloud.addHomeWithin(2,id,'a');
    eq(other.addHomeWithin(2,id,'b').id,home.id);
    assert.ok(other.addBoxWithin(2,id,'c'));
    eq(cloud.addBoxWithin(2,id,'d'),null);
    eq(cloud.boxes(id).filter(b=>b.home).length,1);
    const sub={id:'fixture',plan:null,status:'active',endsAt:null};
    cloud.replaceSubscriptions(id,[sub]);
    assert.throws(()=>other.replaceSubscriptions(id,[{...sub,status:'changed'},sub]),/UNIQUE/);
    eq(cloud.subscriptions(id),[sub]);
  } finally {other.close();cloud.close()}
  console.log('Q3 Q4 two handles, Home quota and replacement rollback OK');

  const dict=new Dictionary(db,secrets);
  const batch=readWords('Wi-Fi, wi fi, C#, C, Café, Cafe\u0301');
  eq(dict.add(Words.parse(batch)).sort(),withWords([],batch).sort());
  const before=dict.list();
  assert.throws(()=>dict.add(Words.parse(Array.from({length:500},(_,i)=>'word'+i))),/at most/);
  eq(dict.list(),before);
  console.log('V4 dictionary, rollback OK');

  const queue=new ChatFollowUps(db,'owner',secrets);
  // Each path gets a savepoint. Compare with independent owner/session/id state.
  let branches=0;
  function visit(q,state,depth){
    eq(q.view('s').messages.map(m=>m.id),state.ids);
    eq(q.view('s').paused,state.paused);
    if(!depth)return;
    for(const op of ['a','b','cancelA','pause','retire','restore','restart','final']){
      db.exec('SAVEPOINT trace');
      let {ids,paused,retired,seen}=structuredClone(state);
      if(op.length===1){
        eq(q.enqueue('s',{id:op,text:op}),!retired);
        if(!retired&&!seen.includes(op)){ids.push(op);seen.push(op)}
      }else if(op==='cancelA'){
        q.cancel('s','a');ids=ids.filter(id=>id!=='a');paused&&=!!ids.length;
      }else if(op==='pause'){q.setPaused('s',true);paused=!!ids.length}
      else if(op==='restart'){q=new ChatFollowUps(db,'owner',secrets);paused=!!ids.length}
      else if(op==='restore'){q.restore('op');if(retired==='op')retired=null}
      else {
        eq(q.retire(['s'],op==='final'?null:'op'),ids.length?'s':null);
        if(!ids.length && retired!=='final')retired=op==='final'?'final':'op';
      }
      branches++;
      visit(q,{ids,paused,seen,retired},depth-1);
      db.exec('ROLLBACK TO trace; RELEASE trace');
    }
  }
  visit(queue,{ids:[],seen:[],paused:false,retired:null},4);
  eq(branches,4680);
  queue.enqueue('s',{id:'a',text:'first'});
  const review=queue.reviewForMove().messages[0];
  eq(queue.edit('s','a','second',review.revision),'saved');
  eq(queue.cancelForMove(review),false);
  eq(queue.retire(['other','s'],'op'),'s');
  eq(queue.enqueue('other',{id:'a',text:'ok'}),true);
  console.log('F1 F2 F3',branches,'nonempty paths plus stale edit and multi-retire OK');

  let fail=true,n=0;
  const routines=new Routines({db,secrets,logger:{error(message){throw Error(message)}},engine:{
    createSession(){return 'r'+(++n)},post(){if(fail)throw Error('fault');return 'started'},
    async stopTurn(){if(fail)throw Error('stop failed')}
  }});
  const triggers=new Triggers({db,routines,secrets});
  const schedule=EventSchedule.parse({kind:'event',source:{kind:'webhook'},maxRunsPerHour:1});
  const routine=routines.create({title:'X',prompt:'X',schedule},t);
  const r=routine.id;
  const send=(key,ms=0)=>triggers.ingest(r,{source:'webhook',type:'test',payload:{},dedupeKey:key},new Date(+t+ms));
  assert.throws(()=>send('a'),/fault/);
  for(const table of ['trigger_seen','routine_runs','trigger_events'])eq(db.prepare('select count(*) from '+table).pluck().get(),0);
  fail=false;
  eq(send('a'),'matched');eq(send('a'),'duplicate');
  for(let i=1;i<=201;i++)eq(send('n'+i,i),'rate_limited');
  eq(send('b',3599999),'rate_limited');eq(send('c',3600000),'matched');
  eq(db.pragma('foreign_key_check'),[]);
  const updated=routines.update(r,{paused:true},new Date(+t-1));
  eq(updated.updatedAt,new Date(+t+1).toISOString());
  eq(updated.nextRunAt,null);
  eq(send('d',3600001),'paused');
  console.log('R3 T1 T2 injected post failure, retry, retention, hour edge, backwards edit OK');
  eq(db.pragma('foreign_keys',{simple:true}),1);
  const children=['routine_alerts','routine_health','routine_owners','routine_read_bindings','trigger_events','trigger_polls','trigger_seen'];
  // Complete the relation fixture. These rows probe the SQL contract independently of provider configuration.
  db.prepare('INSERT INTO routine_alerts (routine_id) VALUES (?)').run(r);
  db.prepare("INSERT INTO routine_owners VALUES (?,'bot')").run(r);
  db.prepare("INSERT INTO routine_read_bindings (routine_id,match_key) VALUES (?,'key')").run(r);
  db.prepare("INSERT INTO trigger_polls VALUES (?,'{}')").run(r);
  const counts=()=>[...children,'routine_runs'].map(table=>db.prepare('SELECT COUNT(*) FROM '+table+' WHERE routine_id=?').pluck().get(r));
  const old=counts();
  assert.ok(old.every(c=>c>0));
  fail=true;
  await assert.rejects(routines.remove(r),/stop failed/);
  eq(counts(),old);assert.ok(routines.get(r));
  fail=false;
  eq(await routines.remove(r),true);
  eq(counts(),old.map(()=>0));
  eq(db.pragma('foreign_key_check'),[]);
  assert.throws(()=>db.prepare("INSERT INTO routine_owners VALUES (?,'bot')").run(r),/FOREIGN KEY/);
  console.log('D2 D3 seven cascades, explicit run deletion, stop rejection and orphan refusal OK');
} finally {
  if(db.open)db.close();
  rmSync(temp,{recursive:true,force:true});
}

let cases=0;
for(const everySeconds of [60,61,3600,31536000]) for(const skipped of [0,1,30,100]) for(const rem of [0,1,1000*everySeconds-1]){
  const slot=everySeconds*1000, due=+t+skipped*slot;
  eq(slotsAt({kind:'interval',everySeconds},t.toISOString(),new Date(due+rem)),{due:new Date(due).toISOString(),next:new Date(due+slot).toISOString()});cases++;
}
console.log('R2',cases,'interval cases OK');
let stepCount=0;
for(const offline of [false,true])for(const access of ['safe','needs_approval','rejected'])
for(const started of [false,true])for(const decision of [null,'approve','deny'])for(const origin of ['task','chat'])
for(const tool of ['write_file','read_file','run_command','mcp__x__y']){
  const events=[{...made,origin:{kind:origin}},{...turn,...(offline&&{voiceCall:'offline'})},{kind:'tool_call',callId:'c',tool,input:{},access}];
  if(decision)events.push({kind:'approval_decided',callId:'c',decision,note:''});
  if(started)events.push({kind:'tool_started',callId:'c'});
  const actual=nextStep(fold(events),{maxModelCallsPerTurn:2,compactAtTokens:500},()=>true);
  if(offline)eq(actual.kind,'record_denial');
  else if(started && origin==='task' && tool!=='read_file')eq(actual.kind,'record_interruption');
  stepCount++;
}
console.log('E5 E6',stepCount,'step inputs including unreachable combinations OK');

for(const [i,label] of ['chat','cron'].entries())for(const status of ['ok','error','denied','cancelled','interrupted']){
  const event={...ended,sessionId:'s'};
  const alert=alertFor(event,()=>[{...made,origin:{kind:label}},turn,{kind:'tool_result',turnId:'t',status},{kind:'assistant_message',turnId:'t',content:[{type:'text',text:'Nothing to report.'}]},event]);
  eq(alert===null,i===1&&status==='ok');
}
const heard=new Transcript(secrets);
for(const text of ['first','correct'])heard.add({id:1,text,speaker:'You',start:0,end:1},true);
eq(heard.count,1);eq(heard.lines()[0].text,'correct');
heard.add({id:2,text:'x'.repeat(1000000),speaker:'You',start:1,end:2},true);eq(heard.count,1);eq(heard.isFull,true);
let tested=0;
for(const a of [0,1,2,60,61])for(const b of [0,1,2,60,61])for(const c of [0,1,8,9]){
  const passed=Chart.safeParse({type:'line',title:'T',labels:Array(a).fill('X'),series:Array(c).fill({name:'N',values:Array(b).fill(0)})}).success;
  eq(passed,a>0&&a<=60&&a===b&&c>=1&&c<=8);tested++;
}
const week=usageWeek(t);
for(const by of ['source','model','provider','routine','bot']){
  const rows=Array.from({length:12},(_,i)=>({at:t.toISOString(),source:'you',model:'m'+i,tokens:i,provider:'test',estimated:false}));
  const result=breakdown(rows,week,new Map(),by);
  eq(result.total,66);eq(summarizeGroups(result.groups).reduce((a,g)=>a+g.tokens,0),66);
}
for(const mark of ['…',' [cut]'])for(let i=0;i<=25;i++){
  const clipped=cut('a😀汉é'.repeat(4),i,mark);
  assert.ok(clipped.isWellFormed() && Buffer.byteLength(clipped)<=i);
}
console.log('N2 M3 P1 B1 X1 notification cases, captions,',tested,'charts, usage, clips OK');
let offers=0;
for(let rollout=0;rollout<=100;rollout++)for(let k=-1;k<100;k++){
  const client={target:'windows',arch:'x86_64',currentVersion:'1.0.0',bucket:k<0?null:k};
  const manifest={version:'1.0.1',killed:false,rollout,platforms:{'windows-x86_64':{url:'https://example.org/',signature:'fixture'}}};
  const offered=decide(manifest,client).kind==='offer';
  eq(offered,k<0?rollout===100:k+1<=rollout);offers+=Number(offered);
}
eq(offers,5051);
console.log('U1 10201 rollout decisions,',offers,'offers OK');
const frame='data:é\n\n: p\n\n';
let partitions=0;
for(let mask=0;mask<2**(frame.length-1);mask++){
  const read=sseReader(), result=[];
  let start=0;
  for(let i=1;i<=frame.length;i++)if(i===frame.length || mask&(1<<(i-1))){
    result.push(...read(frame.slice(start,i)));start=i;
  }
  eq(result,['é']);partitions++;
}
console.log('S1',partitions,'mobile chunk partitions OK');

const log=[];
for(const when of ['before','during','after']){
  const gate=Promise.withResolvers(), a=new AbortController();
  if(when==='before')a.abort();
  const waiting=untilAborted(a.signal,gate.promise);
  if(when==='during')a.abort();
  gate.resolve(1);
  if(when==='after'){eq(await waiting,1);a.abort()}
  else await assert.rejects(waiting,{name:'AbortError'});
}
console.log('C4 abort interleavings OK');
const q=new Queues();
const gate=Promise.withResolvers();
const a=q.run('a',async()=>{log.push(1);await gate.promise;log.push(2);throw Error('fault')});
const b=q.run('a',async()=>{log.push(3);void q.run('a',async()=>{log.push(4)})});
const idle=q.idle();
await q.run('b',async()=>log.push(0));
eq(log,[1,0]);gate.resolve();
await assert.rejects(a,/fault/);await b;await idle;eq(log,[1,0,2,3,4]);
console.log('Q1 Q2 same-key rejection, parallel key and nested idle OK');
let traces=0;
for(const limit of [1,2])for(let keys=0;keys<8;keys++)for(let abort=0;abort<8;abort++)for(let reject=0;reject<8;reject++){
  const cap=new Capacity(limit,1);
  const jobs=[0,1,2].map(i=>({key:String(keys>>i&1),ac:new AbortController()}));
  const active=new Set(),seen=[];
  const done=jobs.map(({key,ac},i)=>cap.run(String(i%2),key,ac.signal,async()=>{
    assert.ok(!active.has(key)&&active.size<limit);active.add(key);seen.push(i);
    await Promise.resolve();active.delete(key);
    if(reject>>i&1)throw Error('work');
    return i;
  }));
  jobs.forEach(({ac},i)=>{if(abort>>i&1)ac.abort()});
  const answers=await Promise.allSettled(done);
  for(const [i,answer] of answers.entries()){
    eq(seen.includes(i),!(abort>>i&1));
    if(abort>>i&1)eq(answer.reason.name,'AbortError');
    else if(reject>>i&1)eq(answer.reason.message,'work');
    else eq(answer.value,i);
  }
  eq([cap.count,cap.waiting.length,cap.running.size,cap.order.length,active.size],[0,0,0,0,0]);
  traces++;
}
console.log('C1 C2 C3',traces,'capacity traces OK');
