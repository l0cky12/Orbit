import {mkdtempSync,rmSync,writeFileSync,writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {startDaemon} from '../dist/daemon.js';
import {lockHome} from '../dist/db.js';
import {ApiClient} from '../dist/client.js';

assert.equal(process.platform,'linux');
if(!process.argv[2]){
  for(const mode of ['control','busy']){
    const home=mkdtempSync(join(tmpdir(),'orbit-stop-'));
    try{
      writeFileSync(join(home,'config.json'),JSON.stringify({port:0,provider:{kind:'fake'}}));
      const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),mode,home],{encoding:'utf8',timeout:40000});
      assert.equal(child.status,0,child.stderr);
      assert.match(child.stdout,/H10 /);
      process.stdout.write(child.stdout);
      lockHome(home).close();
    }finally{rmSync(home,{recursive:true,force:true})}
  }
}else{
  const [, ,mode,home]=process.argv;
  assert.ok(home.startsWith(join(tmpdir(),'orbit-stop-')));
  const daemon=await startDaemon(home,{keychain:'encrypted-file',meetBrowser:{
    available:true,canSignIn:false,hasProfile:()=>false,disconnect(){},async signIn(){},
    open:async()=>({read:async()=>({state:'waiting'}),reply:async()=>false,outline:async()=>[],close:async()=>{}})
  }});
  const api=new ApiClient(daemon.url,daemon.token);
  const {id}=await api.call('POST','/v1/sessions',{});
  await api.call('PUT','/v1/agents',{agents:[{id:'bot-kip',name:'Kip',instructions:'You are Kip.',sessionId:id}]});
  const {active}=await api.call('POST','/v1/meetings/bots/bot-kip/join',{
    link:'https://meet.google.com/abc-defg-hij',consent:true,signedIn:false,useModel:false,replies:false
  });
  assert.ok(active.id);
  const check=()=>lockHome(home).close();
  assert.throws(check,/another daemon/);
  if(mode==='busy'){
    const other=new Database(join(home,'agentd.sqlite'));
    other.exec('BEGIN IMMEDIATE');
    await assert.rejects(daemon.stop(),{code:'SQLITE_BUSY'});
    other.exec('ROLLBACK');
    other.close();
    assert.throws(check,/another daemon/);
    await assert.rejects(daemon.stop(),{code:'SQLITE_BUSY'});
    assert.throws(check,/another daemon/);
    writeSync(1,'H10 DISPROVEN Linux meeting close rejected SQLITE_BUSY, after rollback and second stop home lock still held.\n');
    // The failed stop left resources live. The parent verifies the lock after process exit.
    process.exit(0);
  }else{
    await daemon.stop();
    check();
    console.log('H10 control Linux meeting stopped, home lock available.');
  }
}
