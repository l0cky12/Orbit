import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {openDatabase} from '../src/db.ts';
import {Secrets} from '../src/secrets.ts';
import {EventLog} from '../src/events.ts';
import {fold} from '../src/session.ts';
import {ChatFollowUps} from '../src/chat-follow-ups.ts';
import {breakdown,usageWeek,summarizeGroups} from '../app/src/core/usage.ts';
import {Store} from '../packages/cloud-control-plane/src/store.ts';
const dir=mkdtempSync(join(tmpdir(),'orbit-induction-'));
const path=join(dir,'orbit.sqlite');
const secrets=new Secrets({});
let db=openDatabase(path);
try{
  assert.equal(db.pragma('user_version',{simple:true}),14);
  const log=new EventLog(db,secrets);
  const project=events=>{
    const {turn,lastTurn,title,origin,selection}=fold(events);
    return [turn?.turnId,lastTurn,title,origin,selection,events.at(-1)?.seq];
  };
  let prefixes=0;
  for(const s of ['x','y']){
    log.append(s,[{kind:'session_created',origin:{kind:'chat'},title:s}]);
    log.append(s,[{kind:'chat_pending',text:'pending',turnId:'p'}]);
  }
  const waiting=()=>db.prepare('SELECT session_id FROM chat_pending ORDER BY seq').pluck().all();
  assert.deepEqual(waiting(),['x','y']);
  log.append('x',[{kind:'chat_cancel',turnId:'p'}]);
  assert.deepEqual(waiting(),['y']);
  log.append('y',[{kind:'turn_started',turnId:'p',text:'hi',context:''},
    {kind:'turn_ended',turnId:'p',status:'completed',reason:''}]);
  assert.deepEqual(waiting(),[]);
  for(let i=0;i<48;i++)for(const s of ['x','y']){
    const turnId='turn'+i;
    for(const body of [{kind:'turn_started',turnId,text:s,context:''},
      {kind:'turn_ended',turnId,status:i%2?'cancelled':'completed',reason:String(i)}]){
      log.append(s,[body]);
      assert.deepEqual(project(log.readForView(s)),project(log.read(s)));
      prefixes++;
    }
  }
  const before=log.readAll(0,1000);
  assert.equal(before.length,199);
  db.close();
  db=openDatabase(path);
  assert.deepEqual(new EventLog(db,secrets).readAll(0,1000),before);
  console.log('D1 E3 E4',before.length,'complete events compared after reopen, two pending keys,',prefixes,'view prefixes');

  // F1: quotient by ID order, tombstones, pause, retirement. No operation
  // observes the gaps in position numbers or the value of a review token.
  const initial={rows:[],paused:false,retired:null};
  const ids=['a','b','c'];
  const actions=[...ids.map(id=>'add '+id),...ids.map(id=>'drop '+id),
    'pause','unpause','restart','retire','final','restore'];
  const key=JSON.stringify;
  const paths=new Map([[key(initial),[]]]);
  const advance=(q,s,action)=>{
    const [op,id]=action.split(' ');
    const pending=()=>s.rows.filter(r=>r.live).map(r=>r.id);
    switch(op){
      case 'add':
        assert.equal(q.enqueue('s',{id,text:id}),!s.retired);
        if(!s.retired && !s.rows.some(r=>r.id===id))s.rows.push({id,live:true});
        break;
      case 'drop':
        q.cancel('s',id);
        for(const r of s.rows)if(r.id===id)r.live=false;
        if(!pending().length)s.paused=false;
        break;
      case 'restart':
      case 'pause':
      case 'unpause':
        if(op==='restart')q=new ChatFollowUps(db,'owner',secrets);
        else q.setPaused('s',op==='pause');
        s.paused=op!=='unpause'&&!!pending().length;
        break;
      case 'retire':
      case 'final':
        assert.equal(q.retire(['s'],op==='final'?null:'op'),pending().length?'s':null);
        if(!pending().length && s.retired!=='final')s.retired=op;
        break;
      case 'restore':
        q.restore('op');
        if(s.retired==='retire')s.retired=null;
        break;
      default:throw Error(action);
    }
    const view=q.view('s');
    assert.deepEqual(view.messages.map(m=>m.id),pending());
    assert.equal(view.paused,s.paused);
    assert.deepEqual(db.prepare("select id,text is not null as live from chat_follow_ups where owner='owner' order by position").all(),
      s.rows.map(r=>({id:r.id,live:Number(r.live)})));
    const retired=db.prepare("select operation_id from retired_chat_queues where owner='owner'").get();
    assert.deepEqual(retired,s.retired?{operation_id:s.retired==='final'?null:'op'}:undefined);
    return q;
  };
  const started=performance.now();
  let edges=0;
  for(const [state,prefix] of paths){
    db.exec('SAVEPOINT prefix');
    let queue=new ChatFollowUps(db,'owner',secrets);
    const s=structuredClone(initial);
    for(const step of prefix)queue=advance(queue,s,step);
    assert.equal(key(s),state);
    for(const action of actions){
      db.exec('SAVEPOINT edge');
      const next=structuredClone(s);
      advance(queue,next,action);
      edges++;
      if(!paths.has(key(next)))paths.set(key(next),[...prefix,action]);
      db.exec('ROLLBACK TO edge; RELEASE edge');
    }
    db.exec('ROLLBACK TO prefix; RELEASE prefix');
  }
  console.log('F1',paths.size,'reachable projections,',edges,'edges, max shortest path',
    Math.max(...Array.from(paths.values(),p=>p.length)),Math.round(performance.now()-started),'ms');
  assert.equal(edges,paths.size*actions.length);
  assert.equal(paths.size,174);
  const cloud=new Store(join(dir,'cloud.sqlite'),'test');
  try{
    const {id}=cloud.addAccount('test@example.invalid','test');
    const sub=name=>({id:name,plan:null,status:'active',endsAt:null});
    const prior=[sub('old'),sub('other')];
    cloud.replaceSubscriptions(id,prior);
    const original=cloud.subscriptions(id);
    assert.equal(original.length,2);
    for(let i=1;i<=12;i++){
      assert.throws(()=>cloud.replaceSubscriptions(id,[...Array.from({length:i},(_,n)=>sub(String(n))),sub('0')]),/UNIQUE/);
      assert.deepEqual(cloud.subscriptions(id),original);
    }
  }finally{cloud.close()}
  const now=new Date('2026-05-06T12:00:00Z'),week=usageWeek(now);
  for(const size of [0,1,8,9,10,31]){
    const calls=Array.from({length:size},(_,i)=>({at:now.toISOString(),source:'you',estimated:false,
      tokens:i===0?Number.MAX_SAFE_INTEGER-size+1:1,botId:null,routineId:null,routineName:null,provider:'p',model:'m'+i}));
    const result=breakdown(calls,week,new Map(),'model');
    const summary=summarizeGroups(result.groups);
    assert.equal(result.total,size?Number.MAX_SAFE_INTEGER:0);
    assert.equal(summary.reduce((sum,g)=>sum+BigInt(g.tokens),0n),BigInt(result.total));
  }
  console.log('Q4 12 rollback positions, B1 six safe-boundary group counts');
}finally{
  if(db.open)db.close();
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
