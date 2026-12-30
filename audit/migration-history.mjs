import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {transformSync} from 'esbuild';
import {openDatabase} from '../src/db.ts';
import {SkillAccess} from '../src/skills/skill-access.ts';
import {Secrets} from '../src/secrets.ts';
import {windowsPrivateStorage} from '../src/windows-storage.ts';

// Use the real pre-switch writer, database and migration DDL. Reuse the
// checkout's runtime dependencies for the unchanged interfaces.
const ref='a9bbc399bce942df9e03a32c9e10f7e986e1f8d4';
const oldFiles=new Set(['src/db.ts','src/chat-follow-ups.ts','src/chat-tables.ts','src/search.ts',
  'src/routines/suggestion-tables.ts','src/triggers/tables.ts','src/skills/pulled-skills.ts']);
function old(file){
  const input=execFileSync('git',['show',ref+':'+file],{encoding:'utf8'});
  const code=transformSync(input,{loader:'ts',format:'esm'}).code.replace(/from "([^"]+)"/g,(_,spec)=>{
    if(!spec.startsWith('.'))return 'from "'+import.meta.resolve(spec)+'"';
    const path=join(dirname(file),spec.replace(/\.js$/,'.ts')).replaceAll('\\','/');
    return 'from "'+(oldFiles.has(path)?old(path):pathToFileURL(resolve(path)).href)+'"';
  });
  return 'data:text/javascript;base64,'+Buffer.from(code).toString('base64');
}
const prior=await import(old('src/db.ts'));
const {PulledSkillStore}=await import(old('src/skills/pulled-skills.ts'));
const RealDate=Date;
const home=mkdtempSync(join(tmpdir(),'history-'));
try{
  if(process.platform==='win32')windowsPrivateStorage([home],{action:'secure'});
  for(const elapsed of [1,0]){
    const path=join(home,elapsed+'.sqlite');
    const db=prior.openDatabase(path);
    try{
      assert.equal(db.pragma('user_version',{simple:true}),11);
      let id;
      const provider={name:'Codex',list:async()=>({broken:[],skills:[{id,slug:'notes',name:'Notes',description:'Notes',folder:'notes',files:[]}]})};
      const store=new PulledSkillStore(db,[provider],new Secrets({}),2048);
      for(const [version,decision] of [['first','approved'],['update','rejected']]){
        id=version;
        await store.pull();
        const at=Date.UTC(2026,0,2)+(version==='first'?0:elapsed);
        globalThis.Date=class extends RealDate{constructor(...args){if(args.length)super(...args);else super(at)}};
        try{await store.decide(id,decision)}finally{globalThis.Date=RealDate}
      }
      assert.equal((await store.overview()).skills[0].state,'rejected');
      const rows=db.prepare('SELECT decision,decided_at FROM skill_decisions ORDER BY rowid').all();
      assert.deepEqual(rows.map(r=>r.decision),['approved','rejected']);
      assert.equal(Date.parse(rows[1].decided_at)-Date.parse(rows[0].decided_at),elapsed);
    }finally{db.close()}
    const upgraded=openDatabase(path);
    try{
      assert.equal(upgraded.pragma('user_version',{simple:true}),14);
      assert.equal(upgraded.prepare('SELECT count(*) FROM skill_decisions').pluck().get(),2);
      const {enabled}=new SkillAccess(upgraded).settings('provider')('notes');
      console.log('H13 v11 to v14, elapsed ms',elapsed,'last decision rejected, enabled',enabled);
      assert.equal(enabled,elapsed===0);
    }finally{upgraded.close()}
  }
}finally{rmSync(home,{recursive:true,force:true,maxRetries:5})}
