import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {test} from 'node:test';
import {answers,openWindow} from '../app/test/shell.mjs';
import {load} from '../app/test/vite.mjs';
openWindow('');
Object.assign(document,{querySelectorAll:()=>[],getElementById:()=>({}),querySelector:()=>null});
const {attachFiles}=await load('/src/components/chat/attachments.ts');
const {dropPending,pending}=await load('/src/core/attachments/pending.ts');
const paths=()=>pending.get().files.a?.map(f=>f.path)??[];
test('H17 native local delete and recreate with a repeated UUID',async()=>{
  const {core,start}=await load('/src/ui/session.ts');
  const {deleteBot}=await load('/src/ui/actions.ts');
  answers.forget_bot=()=>{};
  answers.follow=()=>{};
  answers.save_document=()=>{};
  await start();
  const original=crypto.randomUUID;
  const draw=crypto.randomUUID();
  const make=name=>{
    // Only the allocation draw repeats, with the same domain as a fresh UUIDv4.
    crypto.randomUUID=()=>{crypto.randomUUID=original;return draw};
    try{return core.createBot({name,shape:'clover',color:'green',instructions:'Read notes.'})}
    finally{crypto.randomUUID=original}
  };
  const id=make('First');
  assert.equal(id,'bot-'+draw);
  const saves=[];
  answers.save_attachment=()=>{
    const gate=Promise.withResolvers();
    saves.push(gate);
    return gate.promise;
  };
  const old=attachFiles(id,[new File(['text'],'old.txt')]);
  await tick();
  assert.equal(saves.length,1);
  await deleteBot(id);
  assert.ok(!core.snapshot().bots.some(b=>b.id===id));
  assert.equal(pending.get().files[id],undefined);
  assert.equal(make('Second'),id);
  assert.equal(core.snapshot().bots.find(b=>b.id===id)?.name,'Second');
  const current=attachFiles(id,[new File(['other'],'new.txt')]);
  await tick();
  assert.equal(saves.length,2);
  saves[0].resolve('old');
  await old;
  assert.deepEqual(pending.get().files[id].map(item=>item.file.name),['old.txt']);
  saves[1].resolve('new');
  await current;
  assert.deepEqual(pending.get().files[id].map(item=>item.file.name),['old.txt','new.txt']);
});
for(const mode of ['global','delete','same-key']){
  test('H17 real attachment coordinator '+mode,async()=>{
    dropPending();
    const saves=[];
    const removed=[];
    answers.delete_library_file=({path})=>removed.push(path);
    answers.save_attachment=()=>{
      const gate=Promise.withResolvers();
      saves.push(gate);
      return gate.promise;
    };
    const attach=name=>attachFiles('a',[new File(['text'],name)]);
    const old=attach('old.txt');
    await tick();
    assert.equal(saves.length,1);
    if(mode==='global')dropPending();
    else dropPending('a');
    const current=mode==='delete'?null:attach('new.txt');
    await tick();
    saves[0].resolve('old');
    await old;
    // same-key is a component boundary probe. It does not assert UI reachability.
    assert.deepEqual(paths(),mode==='same-key'?['old']:[]);
    if(current){
      saves[1].resolve('new');
      await current;
      assert.deepEqual(paths(),mode==='same-key'?['old','new']:['new']);
    }
    assert.deepEqual(removed,mode==='same-key'?[]:['old']);
  });
}
