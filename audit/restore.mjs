import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {transformSync} from 'esbuild';
import Database from 'better-sqlite3';
import {openDatabase,SCHEMA} from '../src/db.ts';
import {windowsPrivateStorage} from '../src/windows-storage.ts';
import {EventLog} from '../src/events.ts';
import {Secrets} from '../src/secrets.ts';
import {createBackup,restore} from '../src/cli-backup.ts';

const filename=dir=>join(dir,'agentd.sqlite');
if(process.argv[2]==='cut'){
  const [, , ,home,file]=process.argv;
  assert.ok(home.startsWith(join(tmpdir(),'orbit-restore-')) && fs.existsSync(join(home,'.audit-home')));
  const rename=fs.renameSync;
  fs.renameSync=(from,to)=>{
    rename(from,to);
    if(from===filename(home))process.exit(73);
  };
  syncBuiltinESMExports();
  restore(home,file,{dryRun:false});
  throw Error('cut missed');
}
const root=fs.mkdtempSync(join(tmpdir(),'orbit-restore-'));
const dir=name=>{
  const path=join(root,name);
  fs.mkdirSync(path,{mode:0o700});
  if(process.platform==='win32')windowsPrivateStorage([path],{action:'secure'});
  fs.writeFileSync(join(path,'.audit-home'),'');
  return path;
};
const event=title=>({kind:'session_created',title,origin:{kind:'chat'}});
function session(home,write){
  const db=openDatabase(filename(home));
  try{
    const log=new EventLog(db,new Secrets({}));
    if(write)log.append('s',[event(write)]);
    return log.read('s').map(e=>e.title);
  }finally{db.close()}
}
try{
  const old=dir('old'),fresh=dir('new'),file=join(root,'copy');
  assert.deepEqual(session(old,'old'),['old']);
  assert.deepEqual(session(fresh,'new'),['new']);
  createBackup(fresh,file);
  assert.equal(restore(old,file,{dryRun:true}).state,'checked');
  const child=spawnSync(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'cut',old,file],{encoding:'utf8'});
  assert.equal(child.status,73,child.stderr);
  assert.equal(fs.existsSync(filename(old)),false);
  assert.equal(fs.readdirSync(join(old,'before-restore')).length,1);
  assert.deepEqual(session(old),[]);
  assert.equal(restore(old,file,{dryRun:false}).state,'restored');
  assert.deepEqual(session(old),['new']);
  console.log('H3 DISPROVEN cut after first rename, reopening active DB yields [], expected [old] or [new]. Clean retry [new].');

  // Expose only the migration list in an in-memory copy. Production upgrades use the unmodified import.
  const input=fs.readFileSync('src/db.ts','utf8')+'\nexport {MIGRATIONS}';
  const code=transformSync(input,{loader:'ts',format:'esm'}).code.replace(/from "([^"]+)"/g,(_,spec)=>
    'from "' + (spec.startsWith('.')?pathToFileURL(resolve('src',spec.replace(/\.js$/,'.ts'))).href:import.meta.resolve(spec))+'"');
  const {MIGRATIONS}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  assert.equal(MIGRATIONS.length,14);
  for(let v=0;v<=14;v++){
    const path=filename(dir('v'+v));
    let db=new Database(path);
    const at='2026-01-01T00:00:00.000Z';
    const events=[event('before'),{kind:'turn_started',turnId:'t',text:'hello',context:''},{kind:'turn_ended',turnId:'t',status:'completed',reason:''}];
    try{
      db.exec(SCHEMA);
      for(const e of events)db.prepare('INSERT INTO events(session_id,kind,body,created_at) VALUES (?,?,?,?)').run('s',e.kind,JSON.stringify(e),at);
      db.prepare('INSERT INTO memories(text,session_id,call_id,created_at) VALUES (?,?,?,?)').run('sky','s','c',at);
      for(const step of MIGRATIONS.slice(0,v))step(db);
      db.pragma('user_version='+v);
    }finally{db.close()}
    for(let attempt=0;attempt<2;attempt++){
      db=openDatabase(path);
      try{
        assert.equal(db.pragma('user_version',{simple:true}),14);
        assert.deepEqual(db.prepare('select body from events order by seq').pluck().all().map(s=>JSON.parse(s)),events);
        assert.deepEqual(db.prepare('select text,session_id,call_id,created_at from memories').all(),[{text:'sky',session_id:'s',call_id:'c',created_at:at}]);
        assert.deepEqual(db.pragma('foreign_key_check'),[]);
        assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
      }finally{db.close()}
    }
  }
  console.log('H13 TESTED 15 populated schema prefixes v0..14 x upgrade/reopen, 3 events and 1 memory, integrity and FK checks passed.');
}finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:5})}
