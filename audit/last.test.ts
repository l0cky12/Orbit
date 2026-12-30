import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import Database from 'better-sqlite3';
import {enlist,rejoin,turnsOf,workersOf} from '../test/cast.js';
import {call,makeHome,spawnDaemon,until} from '../test/helpers.js';

for(const repeat of ['no','yes']){
  it('I4 retry after cut before append 3, repeated inbox draw '+repeat,async()=>{
    const quiet='no hurry from Pip to Quill';
    const work=[
      call('send_to_agent',{to:'Quill',message:'hello from Pip',priority:true}),
      call('spawn_subagent',{title:'Research',task:'look'}),
      call('send_to_agent',{to:'Quill',message:quiet,priority:false}),
    ].join('\n');
    const home=makeHome();
    const first=await spawnDaemon(home,{entry:'test/crashing-daemon.mjs',env:{CRASH_AT:'3',CRASH_WHEN:'before'}});
    const bots=await enlist(first.api,'Pip','Quill');
    await bots.Pip!.post(work,'the-work').catch(()=>{});
    await first.exited;
    expect(existsSync(join(home.path,'crash.json'))).toBe(true);
    const {api,kill,log}=await spawnDaemon(home,{entry:'audit/repeat-inbox.mjs',env:{REPEAT:repeat}});
    const {Pip,Quill}=rejoin(api,bots);
    await Pip!.post(work,'the-work').catch(e=>{if(!String(e).includes('409'))throw e});
    await until('worker result',async()=>(await turnsOf(Pip!)).some(t=>t.from?.kind==='subagent'));
    await until('priority message',async()=>(await turnsOf(Quill!)).length>0);
    await Promise.all([Pip!.settled(),Quill!.settled()]);
    await Quill!.send('anything new?');
    const [parent,peer]=await Promise.all([turnsOf(Pip!),turnsOf(Quill!)]);
    expect(parent.filter(t=>t.from?.kind==='subagent')).toHaveLength(1);
    expect(peer.filter(t=>t.text==='hello from Pip')).toHaveLength(1);
    expect(await workersOf(api,Pip!)).toMatchObject([{status:'completed',result:'ok'}]);
    expect(log.filter(s=>s.startsWith('fixture teammate draw '))).toEqual(['fixture teammate draw 1','fixture teammate draw '+(repeat==='yes'?1:2)]);
    const copies=peer.reduce((n,t)=>n+t.context.split(quiet).length-1,0);
    expect(copies).toBe(repeat==='yes'?0:1);
    const db=new Database(join(home.path,'agentd.sqlite'),{readonly:true});
    try{
      expect(db.prepare("SELECT count(*) FROM agent_inbox WHERE text=?").pluck().get(quiet)).toBe(copies);
      if(repeat==='yes')expect((await Pip!.results()).some(r=>r.status==='error')).toBe(true);
    }finally{db.close();await kill()}
  });
}
