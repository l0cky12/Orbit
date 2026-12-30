import {it,expect,vi} from 'vitest';
import {Cast,enlist,gate} from '../test/cast.js';
import {makeHome,startInProcess,until} from '../test/helpers.js';
import {Workspace} from '../src/workspace.js';

it.each(['V1','V2','control'])('receives the interjection through daemon HTTP and engine (%s)',async kind=>{
  const held=gate(), aside=gate(), entered=gate();
  const original=Workspace.prototype.read;
  const spy=vi.spyOn(Workspace.prototype,'read').mockImplementation(async function(this:Workspace,path,limit){
    if(path!=='notes')return original.call(this,path,limit);
    await held.opened;
    return {bytes:Buffer.from('blue'),truncated:false};
  });
  const text=kind==='V1'?'x'.repeat(3994):'x'.repeat(16);
  const response=kind==='V2'?'y'.repeat(3972):'yes';
  let delivered='';
  const cast=new Cast(async scene=>{
    if(scene.request.system.startsWith('You write the report'))return 'summary';
    if(!scene.request.tools.length){
      entered.open();
      await aside.opened;
      return response;
    }
    if(!scene.results.length)return {tool:'read_file',input:{path:'notes'}};
    delivered=JSON.stringify(scene.request.messages);
    return 'done';
  });
  const stop=new AbortController();
  try{
    const {api,daemon}=await startInProcess(makeHome(),cast);
    const bots=await enlist(api,'Ember');
    const {callId}=await api.call<{callId:string}>('POST','/v1/sessions/'+bots.Ember!.id+'/voice-calls',
      {voiceCall:'standard',persona:{id:'bot-ember',instructions:'You are Ember.'}});
    const path='/v1/voice-calls/'+callId;
    const stream=await fetch(daemon.url+path+'/stream',{headers:{authorization:'Bearer '+daemon.token},signal:stop.signal});
    expect(stream.status).toBe(200);
    let updates='';
    const pump=(async()=>{
      for await(const bytes of stream.body!) updates+=Buffer.from(bytes).toString();
    })().catch(e=>{if(!stop.signal.aborted)throw e});
    await api.call('POST',path+'/turns',{turnId:'a',text:'Read notes'});
    await until('tool running',()=>updates.includes('"acting"'));
    await api.call('POST',path+'/turns',{turnId:'b',text,aside:true});
    await entered.opened;
    if(kind!=='V1'){
      aside.open();
      await until('aside finished',()=>updates.includes('"ended"'));
    }
    held.open();
    await until('main model received interjection',()=>!!delivered);
    expect(delivered).toContain('While the last action ran');
    if(kind==='control')expect(delivered).toContain('User: '+text);
    else{
      expect(delivered).toContain('[earlier part left out]');
      expect(delivered).not.toContain('User: '+text);
      if(kind==='V2')expect(delivered).toContain('[earlier part left out]\\nYou: '+response);
    }
    aside.open();
    await until('both turns ended',()=>updates.split('"ended"').length>=3);
    await api.call('POST',path+'/end',{});
    stop.abort();
    await pump;
  }finally{stop.abort();held.open();aside.open();spy.mockRestore()}
});
