import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openDatabase} from '../src/db.ts';
import {Secrets} from '../src/secrets.ts';
import {EventLog} from '../src/events.ts';
import {CallWords} from '../src/voice-calls/words.ts';
import {VoiceCalls} from '../src/voice-calls/calls.ts';
import {createBackup,restore} from '../src/cli-backup.ts';
import {windowsPrivateStorage} from '../src/windows-storage.ts';

function open(home){
  const db=openDatabase(join(home,'agentd.sqlite'));
  const words=new CallWords(db,join(home,'call-words.sqlite'));
  const secrets=new Secrets({});
  return {db,words,secrets,log:new EventLog(db,secrets,words)};
}
async function recover(ctx,archive){
  const calls=new VoiceCalls({...ctx,hasWorker:()=>false,logger:{error(){throw Error('report failed')}},
    engine:{useCalls(){},view:()=>({status:'idle'}),async report(id,lines){
      assert.equal(id,'c');
      assert.match(lines.join('\n'),/remember blue/);
      if(archive){
        assert.equal(ctx.words.of(id).size,1);
        assert.equal(ctx.log.read('s').at(-1).kind,'call_ended');
        createBackup(archive.home,archive.file);
        process.exit(83);
      }
      return {text:'blue',model:'test',usage:{contextTokens:1,outputTokens:1}};
    }}});
  calls.recover();
  return calls;
}
async function settled(ctx){
  const calls=await recover(ctx);
  await calls.close();
  return calls;
}
if(process.argv[2]==='cut'){
  const [, , ,home,target]=process.argv;
  assert.ok(home.startsWith(join(tmpdir(),'orbit-wordcut-')));
  const ctx=open(home);
  const append=ctx.log.append.bind(ctx.log);
  ctx.log.append=(id,bodies)=>{
    append(id,bodies);
    if(bodies[0].kind===target && ctx.db.inTransaction)process.exit(81);
  };
  const forget=ctx.words.forget.bind(ctx.words);
  ctx.words.forget=id=>{
    forget(id);
    if(target==='forget' && ctx.db.inTransaction)process.exit(81);
  };
  if(target==='backup')await recover(ctx,{home,file:join(home,'copy')});
  else await settled(ctx);
  if(target==='committed' && !ctx.db.inTransaction && ctx.words.of('c').size===0)process.exit(82);
  throw Error('cut not reached');
}
for(const cut of ['call_report','call_closed','forget','committed','backup']){
  const dir=mkdtempSync(join(tmpdir(),'orbit-wordcut-'));
  if(process.platform==='win32')windowsPrivateStorage([dir],{action:'secure'});
  let ctx=open(dir);
  try{
    ctx.log.append('s',[{kind:'session_created',title:'x',origin:{kind:'chat'}}]);
    ctx.log.append('c',[{kind:'session_created',title:'x',origin:{kind:'call',parentSessionId:'s'}}]);
    ctx.log.append('c',[{kind:'turn_started',turnId:'t',text:'remember blue',context:'',voiceCall:'standard'},
      {kind:'turn_ended',turnId:'t',status:'completed',reason:''}]);
    assert.equal(ctx.words.of('c').size,1);
    ctx.db.close();
    const child=spawnSync(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'cut',dir,cut],{encoding:'utf8'});
    if(cut==='backup'){
      assert.equal(child.status,83,child.stderr);
      const target=join(dir,'fresh');
      assert.equal(restore(target,join(dir,'copy'),{dryRun:false}).state,'restored');
      for(let i=0;i<2;i++){
        ctx=open(target);
        const calls=await recover(ctx);
        assert.equal(ctx.log.read('s').at(-1).kind,'call_ended');
        assert.equal(ctx.log.read('s').some(e=>e.kind==='call_report'),false);
        assert.equal(ctx.log.read('c').some(e=>e.kind==='turn_started'),true);
        assert.equal(ctx.words.of('c').size,0);
        assert.deepEqual(calls.report('c'),{state:'writing'});
        assert.equal(calls.isBusy,false);
        await calls.close();
        ctx.db.close();
      }
      console.log('H6 backup during interrupted report -> two fresh opens: writing, no speech, no work');
      continue;
    }
    const committed=cut==='committed';
    assert.equal(child.status,committed?82:81,child.stderr);
    ctx=open(dir);
    const state=()=>[ctx.log.read('s').filter(e=>e.kind==='call_report').length,
      ctx.log.read('c').filter(e=>e.kind==='call_closed').length,ctx.words.of('c').size];
    assert.deepEqual(state(),committed?[1,1,0]:[0,0,1]);
    await settled(ctx);
    assert.deepEqual(state(),[1,1,0]);
    console.log('H6',cut,'->',committed?'saved':'recoverable','-> one report, one closure, zero word rows');
  }finally{
    if(ctx.db.open)ctx.db.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}
