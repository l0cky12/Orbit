import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/db.ts';
import {Secrets} from '../src/secrets.ts';
import {Dictionary,Words} from '../src/voice/dictionary.ts';
assert.ok(process.argv[2],'pass path to Node 24.0.0');
const run=bin=>JSON.parse(execFileSync(bin,['--experimental-strip-types','--input-type=module','-e',String.raw`
  import {readWords,withWords} from './app/src/core/voice/dictionary.ts';
  const batch=readWords('\ua7ce,\ua7cf');
  console.log(JSON.stringify({batch,client:withWords([],batch),version:process.versions.unicode}));
`],{encoding:'utf8'}));
const old=run(process.argv[2]),current=run(process.execPath);
assert.equal(old.version,'16.0');
assert.equal(current.version,'17.0');
assert.deepEqual(old.batch,current.batch);
assert.equal(old.client.length,2);
assert.equal(current.client.length,1);
const dir=mkdtempSync(join(tmpdir(),'orbit-dictionary-'));
const db=openDatabase(join(dir,'dictionary.sqlite'));
try{
  const dictionary=new Dictionary(db,new Secrets({}));
  const actual=dictionary.add(Words.parse(old.batch));
  assert.deepEqual(actual,current.client);
  assert.deepEqual(actual,['\ua7cf']);
  console.log('V4 client Unicode 16',old.client.length,'client Unicode 17',current.client.length,'daemon Unicode 17',actual.length);
}finally{
  db.close();
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
