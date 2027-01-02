import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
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
  const daemon=await startDaemon(home,{keychain:'encrypted-file'});
  const api=new ApiClient(daemon.url,daemon.token);
  const {id}=await api.call('POST','/v1/sessions',{});
  await api.call('PUT','/v1/agents',{agents:[{id:'bot-kip',name:'Kip',instructions:'You are Kip.',sessionId:id}]});
  const claimed=api.call('POST','/v1/meetings/recorder/claim',{});
  await api.call('POST',`/v1/sessions/${id}/messages`,{text:'https://meet.google.com/abc-defg-hij keep it on this computer'});
  const {start}=await claimed;
  await api.call('POST',`/v1/meetings/${start.id}/begin`,{app:null,hearsYou:true});
  const check=()=>lockHome(home).close();
  assert.throws(check,/another daemon/);
  if(mode==='busy'){
    const other=new Database(join(home,'agentd.sqlite'));
    other.exec('BEGIN IMMEDIATE');
    // A recording that cannot be saved must not keep the rest of the daemon alive.
    await daemon.stop();
    other.exec('ROLLBACK');
    other.close();
    check();
    console.log('H10 a recording that could not be saved did not keep the home lock.');
  }else{
    await daemon.stop();
    check();
    console.log('H10 control Linux meeting stopped, home lock available.');
  }
}
