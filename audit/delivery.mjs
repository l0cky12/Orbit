import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/db.ts';
import {EventLog} from '../src/events.ts';
import {Secrets} from '../src/secrets.ts';
import {Routines} from '../src/routines/routines.ts';
import {Triggers} from '../src/triggers/triggers.ts';
import {EventSchedule} from '../src/triggers/event.ts';
import {Pollers} from '../src/triggers/pollers.ts';
import {GitHubApi,GitHubCursor} from '../src/triggers/github.ts';
import {savedCursor} from '../src/triggers/cursors.ts';
import {openSlackDatabase} from '../src/connectors/slack/database.ts';
import {planDelivery,claimDelivery,cutOffDelivery} from '../src/connectors/slack/delivery.ts';
const base=Date.parse('2026-01-01T00:00:00Z');
const at=seconds=>new Date(base+1000*seconds).toISOString();
const secrets=new Secrets({});
const logger={error(message,extra){throw Error(message+JSON.stringify(extra))}};

async function poll(db,move){
  let n=0,seconds=720;
  const clock=()=>new Date(at(seconds));
  const routines=new Routines({db,secrets,logger,engine:{createSession:()=>String(++n),post:()=>'started'}});
  const triggers=new Triggers({db,routines,secrets});
  const source={kind:'github',repository:'o/r',topics:['issue']};
  const schedule=EventSchedule.parse({kind:'event',source,maxRunsPerHour:60});
  const {id}=routines.create({title:'Issue',prompt:'Read',schedule},new Date(base));
  const issues=Array.from({length:51},(_,i)=>({number:i+1,title:'title',user:null,
    html_url:'https://example.invalid/'+(i+1),created_at:at(60+i),updated_at:at(60+i)}));
  const pages=[];
  const api=new GitHubApi({current:()=>true,url:'https://example.invalid',send:async address=>{
    const params=new URL(address).searchParams;
    const page=Number(params.get('page')??1),size=Number(params.get('per_page'));
    assert.equal(params.get('sort'),'updated');
    assert.equal(params.get('direction'),'desc');
    assert.equal(size,50);
    if(move && pages.length===1)issues[0].updated_at=at(721);
    const rows=issues.slice().sort((a,b)=>b.updated_at.localeCompare(a.updated_at)).slice((page-1)*size,page*size);
    pages.push(rows.map(row=>row.number));
    return Response.json(rows);
  }});
  const work=new Pollers({db,routines,triggers,github:()=>api,secrets,logger,clock,ready:async()=>{}});
  for(seconds of [720,781]){
    work.tick();await work.settled();
    assert.equal(work.state(id).problem,null);
    assert.equal(savedCursor(db,id,GitHubCursor).readAt,at(seconds));
    const seen=db.prepare('select dedupe_key from trigger_seen').pluck().all();
    assert.equal(seen.length,move?50:51);
    assert.equal(seen.includes('o/r#1:opened'),!move);
  }
  await work.close();
  assert.equal(pages[0].length,50);
  assert.deepEqual(pages[1],move?[2]:[1]);
  if(move)assert.equal(pages[2][0],1);
}

function slack(dir,db,cut){
  const events=new EventLog(db,secrets),prompt='Deliver to Slack: #notes';
  const routine={id:'r',prompt};
  const deps={db:openSlackDatabase(dir),events,workspaces:[{id:'w',host:'example.invalid',deliverTo:[{id:'c',name:'notes'}]}],
    routines:{get:()=>routine,isRestricted:()=>false,run:()=>({trigger:'schedule'})},isLoaded:()=>true};
  try{
    events.append('s',[{kind:'session_created',origin:{kind:'cron',jobId:'r'},title:'x'},
      {kind:'turn_started',turnId:'t',text:prompt,context:''}]);
    planDelivery('s',deps);
    events.append('s',[{kind:'assistant_message',turnId:'t',content:[{type:'text',text:'ok'}]},
      {kind:'turn_ended',turnId:'t',status:'completed',reason:''}]);
    let claims=0;
    const trySend=()=>{
      const result=claimDelivery('s',deps);
      if(result){assert.deepEqual(result,{workspace:'w',channel:'c',text:'ok'});claims++}
    };
    if(cut!=='planned')trySend();
    deps.db.close();
    deps.db=openSlackDatabase(dir);
    assert.equal(!!cutOffDelivery(deps.db),cut!=='planned');
    planDelivery('s',deps);
    trySend();trySend();
    assert.equal(claims,1);
  }finally{deps.db.close()}
}

for(const scenario of ['control','move','planned','claimed']){
  const dir=mkdtempSync(join(tmpdir(),'orbit-delivery-'));
  const db=openDatabase(join(dir,'agentd.sqlite'));
  try{
    if(scenario==='move'||scenario==='control')await poll(db,scenario==='move');
    else slack(dir,db,scenario);
  }finally{db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
}
console.log('H15 DISPROVEN 51 eligible issues, edit across pages: 50 seen after two successful polls. Static control 51.');
console.log('H5 TESTED Slack reopens before or after claim, two retry attempts, exactly one delivery claim in each run.');
