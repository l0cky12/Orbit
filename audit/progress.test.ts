import {expect,it,vi} from 'vitest';
import Database from 'better-sqlite3';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {request,Server} from 'node:http';
import type {Socket} from 'node:net';
import {once} from 'node:events';
import {setImmediate as next} from 'node:timers/promises';
import {Cast,enlist,gate} from '../test/cast.js';
import {makeHome,startInProcess,until} from '../test/helpers.js';
import {Workspace} from '../src/workspace.js';
import {lockHome} from '../src/db.js';

it.each(['single','overlap','control'])('H1 H2 H18 typed task at the commit boundary (%s)',async scenario=>{
  const home=makeHome(),voice=gate(),answered=gate(),entered=gate(),reading=gate();
  const original=Workspace.prototype.read;
  const read=vi.spyOn(Workspace.prototype,'read').mockImplementation(async function(this:Workspace,path,limit){
    if(path!=='notes')return original.call(this,path,limit);
    reading.open();
    await voice.opened;
    return {bytes:Buffer.from('blue'),truncated:false};
  });
  let tries=0;
  const cast=new Cast(async scene=>{
    if(scene.request.system.startsWith('You write the report'))return 'summary';
    if(scene.heard.includes('Weather')){
      tries++;
      entered.open();
      await answered.opened;
      return 'Sunny';
    }
    return scene.results.length?'blue':{tool:'read_file',input:{path:'notes'}};
  });
  const {daemon,api}=await startInProcess(home,cast);
  const db=new Database(join(home.path,'agentd.sqlite'));
  try{
    const {Ember:root}=await enlist(api,'Ember');
    const path='/v1/sessions/'+root!.id;
    let call='';
    if(scenario!=='single'){
      const {callId}=await api.call<{callId:string}>('POST',path+'/voice-calls',
        {voiceCall:'standard',persona:{id:'bot-ember',instructions:'You are Ember.'}});
      call='/v1/voice-calls/'+callId;
      await api.call('POST',call+'/turns',{turnId:'speech',text:'Read notes'});
      await reading.opened;
    }
    const send=()=>api.call('POST',path+'/messages?concurrent=1',{turnId:'typed',text:'Weather tomorrow'});
    expect(await send()).toEqual({result:'started'});
    await entered.opened;
    const kinds=()=>db.prepare("select kind from events where json_extract(body,'$.turnId')='typed' order by seq").pluck().all();
    expect(kinds()).toContain('turn_started');
    if(scenario!=='control')db.exec('BEGIN IMMEDIATE');
    answered.open();
    await next();
    if(db.inTransaction)db.exec('ROLLBACK');
    const hasEnd=()=>kinds().includes('turn_ended');
    if(scenario==='control')await until('typed completion while read blocked',hasEnd);
    else expect(hasEnd()).toBe(false);
    voice.open();
    if(call){
      await until('voice completion',()=>db.prepare("select 1 from events where kind='turn_ended' and json_extract(body,'$.turnId')='speech'").get());
      await api.call('POST',call+'/end',{});
      await until('report',()=>db.prepare("select 1 from events where kind='call_report'").get());
    }
    expect(await send()).toEqual({result:'duplicate'});
    expect(tries).toBe(1);
    if(scenario==='control')return;
    expect(kinds()).not.toContain('assistant_message');
    expect(hasEnd()).toBe(false);
    expect((await root!.events()).filter(e=>'turnId' in e && e.turnId==='typed').map(e=>e.kind)).toEqual(['turn_started']);
    console.log('stranded',scenario,kinds());
    await daemon.stop();
    await startInProcess(home,cast);
    await until('recovered on restart',hasEnd);
    expect(kinds().filter(x=>x==='turn_ended')).toHaveLength(1);
    expect(tries).toBe(2);
  }finally{
    voice.open();answered.open();db.close();read.mockRestore();
  }
},45000);

it.each(['open','closed'])('H12 rollback with original client %s',async mode=>{
  const listen=vi.spyOn(Server.prototype,'listen');
  const {daemon,api}=await startInProcess(makeHome());
  const server=listen.mock.instances.find(s=>{
    const address=s.address();
    return address && typeof address!=='string' && address.port===Number(new URL(daemon.url).port);
  });
  listen.mockRestore();
  expect(server).toBeDefined();
  const {Ember:root}=await enlist(api,'Ember');
  const operationId=randomUUID();
  const undo=()=>api.call('POST','/v1/desktop/restore-queues',{operationId});
  const send=()=>api.call('POST','/v1/sessions/'+root!.id+'/follow-ups',{id:'one',text:'hello'});
  const payload=JSON.stringify({operationId,sessionIds:[root!.id]});
  // Force stream mode, then delay the read on one connection. Both clients finish
  // writing and the closed variant also disconnects before the rollback starts.
  const paused=new Promise<Socket>(resolve=>server!.once('connection',socket=>{
    socket.on('data',()=>{});
    resolve(socket.pause());
  }));
  const req=request(daemon.url+'/v1/desktop/retire-queues',{agent:false,method:'POST',headers:{
    authorization:'Bearer '+daemon.token,'content-type':'application/json','content-length':Buffer.byteLength(payload)}});
  const written=once(req,'finish');
  req.on('error',()=>{});
  req.end(payload);
  const socket=await paused;
  const db=new Database(join(daemon.config.home,'agentd.sqlite'),{readonly:true});
  const retired=()=>db.prepare('select session_id from retired_chat_queues where operation_id=?').pluck().get(operationId);
  try{
    await written;
    if(mode==='closed'){
      const closed=new Promise(resolve=>req.once('close',resolve));
      req.destroy();
      await closed;
    }
    await new Promise(r=>setTimeout(r,50));
    expect(retired()).toBeUndefined();
    // Receipt has been produced. Delay its consumption (the desktop clears
    // the pending operation only after checking the JSON) until retire commits.
    const rollback=request(daemon.url+'/v1/desktop/restore-queues',{method:'POST',agent:false,headers:{
      authorization:'Bearer '+daemon.token,'content-type':'application/json'}});
    const response=once(rollback,'response');
    rollback.end(JSON.stringify({operationId}));
    const [receipt]=await response;
    expect(receipt.statusCode).toBe(200);
    expect(retired()).toBeUndefined();
    socket.resume();
    await until('late commit',()=>retired()===root!.id,2000);
    let json='';
    for await(const chunk of receipt)json+=chunk;
    expect(JSON.parse(json)).toEqual({restored:true});
    expect(retired()).toBe(root!.id);
    await expect(send()).rejects.toThrow(/removed/);
    await undo();
    await send();
  }finally{socket.resume();req.destroy();db.close()}
});

it('H10 releases the home lock on an ordinary local stop',async()=>{
  const home=makeHome();
  const {daemon}=await startInProcess(home);
  const check=()=>lockHome(home.path).close();
  expect(check).toThrow(/another daemon/);
  await daemon.stop();
  check();
});
