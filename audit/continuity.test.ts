import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import Database from 'better-sqlite3';
import {Cast,enlist} from '../test/cast.js';
import {initHome} from '../src/home/account.js';
import {createBackup,restore} from '../src/cli-backup.js';
import {CLIENT_ID_NAME,CLIENT_SECRET_NAME} from '../src/google/oauth.js';
import type {DraftCard} from '../src/cards/draft-send/cards.js';
import type {ApiClient} from '../src/client.js';
import {call,makeHome,Session,startInProcess,until,type Home} from '../test/helpers.js';
import {MockGoogle,CLIENT} from '../test/mock-google.js';
import {DaemonClient} from '../apps/mobile/src/api/client.js';
import {createChat} from '../apps/mobile/src/state/chat.js';
import {createUnsent} from '../apps/mobile/src/state/connection.js';
import {addEvents,emptyTranscript,type Transcript} from '../apps/mobile/src/state/transcript.js';
import {memoryVault,randomBytes} from '../apps/mobile/test/helpers.js';

function checkpoint(home: Home) {
  const path=join(makeHome().path,'copy');
  createBackup(home.path,path);
  return ()=>expect(restore(home.path,path,{dryRun:false}).state).toBe('restored');
}
function keepPort(home:Home,file:string,url:string){
  const path=join(home.path,file);
  writeFileSync(path,JSON.stringify({...JSON.parse(readFileSync(path,'utf8')),port:Number(new URL(url).port)}));
}

it('H4 a successful retry can leave zero active placements',async()=>{
  const dst=makeHome();
  const login={email:'owner@example.com',password:'an isolated test account'};
  await initHome(dst.path,login.email,login.password,0);
  const remote=await startInProcess(dst);
  const server=remote.daemon.homeUrl!;
  const credentials=async()=>{
    const reply=await fetch(server+'/v1/home/login',{method:'POST',body:JSON.stringify(login)});
    expect(reply.ok).toBe(true);
    const {account,token}=await reply.json();
    return {server,token,accountId:account.id};
  };
  const first=await credentials();
  const rewind=checkpoint(dst);
  const src=await startInProcess(makeHome());
  const chat=await Session.create(src.api);
  const bot={id:'kip',name:'Kip',instructions:'Keep notes.',selection:null,profile:null};
  await src.api.call('PUT','/v1/agents',{agents:[{id:bot.id,name:bot.name,instructions:bot.instructions,sessionId:chat.id}]});
  const move=(auth:typeof first)=>src.api.call('POST','/v1/home/move',{...auth,bots:[bot],byBot:{kip:chat.id},botByRoutine:{}});
  expect(await move(first)).toEqual({ok:true});
  expect(await new Session(remote.api,chat.id).view()).toMatchObject({id:chat.id});
  await expect(chat.post('inactive')).rejects.toThrow('409');
  await remote.daemon.stop();
  rewind();
  keepPort(dst,'home-account.json',server);
  const after=await startInProcess(dst);
  expect(after.daemon.homeUrl).toBe(server);
  const again=await credentials();
  expect(again.accountId).toBe(first.accountId);
  expect(await move(again)).toEqual({ok:true});
  await expect(chat.post('still inactive')).rejects.toThrow('409');
  await expect(new Session(after.api,chat.id).view()).rejects.toThrow('404');
  expect(await after.api.call('GET','/v1/home/profile')).toMatchObject({bots:[]});
});

it('H5 one draft key can commit two messages at a non-deduplicating endpoint',async()=>{
  const google=await MockGoogle.start();
  const path='/gmail/users/me/messages/send';
  const outbox:string[]=[];
  Object.defineProperty(google.answers,'POST '+path,{get(){
    const id='m'+(outbox.length+1);
    outbox.push(id);
    return {id,threadId:'t9'};
  }});
  const home=makeHome({},{[CLIENT_ID_NAME]:CLIENT.id,[CLIENT_SECRET_NAME]:CLIENT.secret});
  const boot=()=>startInProcess(home,undefined,{google:{urls:google.urls}});
  const {api,daemon}=await boot();
  const {login}=await api.call<{login:{url:string}}>('POST','/v1/google/login',{service:'gmail'});
  await fetch(login.url);
  const session=await Session.create(api);
  await session.send(call('draft_external_message',{gmail:{to:['kim@example.com'],subject:'Friday',body:'See you at nine.'}}));
  const [result]=await session.results();
  expect(result?.status).toBe('ok');
  const {draftCard:id}=JSON.parse(result!.output);
  const endpoint='/v1/draft-cards/'+id;
  const {card}=await api.call<{card:DraftCard}>('GET',endpoint);
  const request={draft:card.draft,revision:card.revision};
  const send=async(client:ApiClient)=>(await client.call<{card:DraftCard}>('POST',endpoint+'/send',request)).card.state;
  const rewind=checkpoint(home);
  expect(await send(api)).toBe('sent');
  expect(await send(api)).toBe('sent');
  expect(outbox).toEqual(['m1']);
  await daemon.stop();
  rewind();
  const after=await boot();
  expect(await send(after.api)).toBe('sent');
  expect(outbox).toEqual(['m1','m2']);
  const wire=google.requests.filter(r=>r.path===path);
  expect(wire).toHaveLength(2);
  expect(wire[1]?.body).toEqual(wire[0]?.body);
});

it('H6 a missing report loses its explicit failure on fresh restore',async()=>{
  const home=makeHome();
  const cast=new Cast(scene=>{
    if(scene.request.system.startsWith('You write the report'))throw Error('fixture offline');
    return 'Noted.';
  });
  const {api,daemon}=await startInProcess(home,cast,{calls:{retryMs:[60000]}});
  const {Ember}=await enlist(api,'Ember');
  const {callId}=await api.call<{callId:string}>('POST','/v1/sessions/'+Ember!.id+'/voice-calls',
    {voiceCall:'standard',persona:{id:'bot-ember',instructions:'You are Ember.'}});
  const path='/v1/voice-calls/'+callId;
  const query=(h:Home,file:string,sql:string)=>{
    const db=new Database(join(h.path,file),{readonly:true});
    try{return db.prepare(sql).pluck().get(callId)}finally{db.close()}
  };
  const words=(h:Home)=>query(h,'call-words.sqlite',"SELECT COUNT(*) FROM words WHERE session_id=? AND body LIKE '%remember blue%'");
  await api.call('POST',path+'/turns',{turnId:'speech',text:'remember blue'});
  await until('committed speech',()=>query(home,'agentd.sqlite',"SELECT 1 FROM events WHERE session_id=? AND kind='turn_ended'")===1);
  await api.call('POST',path+'/end',{});
  const report=(client:ApiClient)=>client.call<{state:string}>('GET',path+'/report');
  await until('explicit failure',async()=>(await report(api)).state==='failed');
  expect(words(home)).toBeGreaterThan(0);
  const file=join(makeHome().path,'snapshot');
  createBackup(home.path,file);
  await daemon.stop();
  const fresh=makeHome();
  expect(restore(fresh.path,file,{dryRun:false}).state).toBe('restored');
  const available=new Cast(()=>'Facts\n- Blue.');
  const after=await startInProcess(fresh,available);
  expect(words(fresh)).toBe(0);
  expect(await report(after.api)).toEqual({state:'writing'});
  expect(available.scenes).toHaveLength(0);
});

it('H7 a live mobile chat skips a replacement prefix at the same cursor',async()=>{
  const home=makeHome();
  const {api,daemon}=await startInProcess(home);
  const session=await Session.create(api);
  const rewind=checkpoint(home);
  await session.send('OLD');
  const cursors:string[]=[];
  const client=new DaemonClient({url:daemon.url,token:daemon.token,randomBytes,fetch:async(url,init)=>{
    const response=await fetch(url,init);
    if(url.endsWith('/stream') && response.ok)cursors.push(new Headers(init.headers).get('last-event-id')!);
    return response;
  }});
  const id=session.id;
  const chat=createChat({client,sessionId:id,unsent:createUnsent(memoryVault())});
  const state=()=>chat.store.get().transcript;
  const users=(t:Transcript)=>t.entries.flatMap(e=>e.kind==='user'?[e.text]:[]);
  const fresh=async()=>addEvents(emptyTranscript,await client.events(id,0));
  try{
    const before=await fresh();
    chat.resume();
    await until('old replay',()=>state().lastSeq===before.lastSeq);
    expect(users(state())).toEqual(['OLD']);
    chat.pause();
    await daemon.stop();
    rewind();
    keepPort(home,'config.json',daemon.url);
    const after=await startInProcess(home);
    expect(after.daemon.url).toBe(daemon.url);
    const same=new Session(after.api,id);
    await same.send('NEW');
    const replacement=await fresh();
    expect(replacement.lastSeq).toBe(before.lastSeq);
    expect(users(replacement)).toEqual(['NEW']);
    chat.resume();
    await until('resumed stream',()=>cursors.length>=2);
    expect(cursors).toEqual(['0',String(replacement.lastSeq)]);
    expect(users(state())).toEqual(['OLD']);
    await same.send('TAIL');
    const full=await fresh();
    await until('live tail',()=>state().lastSeq===full.lastSeq);
    expect(users(full)).toEqual(['NEW','TAIL']);
    expect(users(state())).toEqual(['OLD','TAIL']);
    expect(chat.store.get().link).toBe('live');
  }finally{chat.pause()}
});
