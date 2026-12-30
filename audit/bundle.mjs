import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
assert.equal(process.platform,'win32');
assert.equal(process.versions.node.split('.')[0],'24');
const root=mkdtempSync(join(tmpdir(),'orbit-layout-'));
try{
  const dir=join(root,'agentd');
  const run=(...args)=>execFileSync(process.execPath,args,{stdio:'inherit'});
  run('scripts/build-go.mjs','tailnet');
  run('scripts/bundle-agentd.mjs',dir);
  const manifest=join(dir,'package.json');
  const {bin}=JSON.parse(readFileSync(manifest));
  assert.deepEqual(bin,{agentd:'dist/main.js',agentctl:'dist/cli.js'});
  const entries=[...Object.values(bin),'dist/pages/diagram-worker.js','dist/orbit-storage.exe','dist/orbit-tailnet.exe'];
  for(const file of entries){
    const path=join(dir,file);
    assert.ok(statSync(path).size>0,file);
    if(file.endsWith('.js'))run('--check',path);
    else assert.equal(readFileSync(path).subarray(0,2).toString(),'MZ');
  }
  // Keep the mapped Windows DLL in a short-lived process so cleanup can remove it.
  execFileSync(process.execPath,['-e',"new (require('better-sqlite3'))(':memory:').close()"],{cwd:dir});
  console.log('H11 TESTED Windows staged agentd bundle, 3 JS entries, 2 PE helpers, SQLite native binding and bundler diagnostics passed.');
}finally{rmSync(root,{recursive:true,force:true,maxRetries:5})}
