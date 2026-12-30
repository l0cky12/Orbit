import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { indexedDB } from 'fake-indexeddb';
import { openDatabase } from '../src/db.ts';
import { Secrets } from '../src/secrets.ts';
import { EventLog } from '../src/events.ts';
import { alertFor } from '../src/notifications/alerts.ts';
import { Routines } from '../src/routines/routines.ts';
import { slotsAt } from '../src/routines/schedule.ts';
import { previewOf } from '../apps/mobile/src/routines/schedule-preview.ts';
import { scheduleDraftOf, writeSchedule } from '../apps/mobile/src/routines/schedule-draft.ts';
import { linesOf, newest } from '../src/voice-calls/transcript.ts';
import { CallWords } from '../src/voice-calls/words.ts';
import { VoiceCalls } from '../src/voice-calls/calls.ts';
import { forChat, MeetingNotes } from '../src/meet/notes.ts';
import { checkFile } from '../app/src/core/attachments/files.ts';
import { keepFile, findFile } from '../app/src/core/attachments/store.ts';
import { Reminders } from '../src/reminders/reminders.ts';
import { Workspace } from '../src/workspace.ts';
import { Attachments } from '../src/attachments.ts';
import nodeCrypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

const strict = process.argv.includes('--regression');
const failures = [];
function witness(id, actual, expected, baseline) {
  console.log(id, JSON.stringify({actual, expected}));
  if (strict) {
    try { assert.deepEqual(actual, expected); } catch { failures.push(id); }
  } else assert.deepEqual(actual, baseline, 'Baseline changed. Reclassify ' + id);
}
const epoch = new Date('2026-01-01T00:00:00Z');
const db = openDatabase(':memory:');
const secrets = new Secrets({});
const temp = mkdtempSync(join(tmpdir(), 'orbit-audit-'));
try {
  const words = new CallWords(db, join(temp,'words.sqlite'));
  const log = new EventLog(db,secrets,words);
  const create = (id,origin) => log.append(id,[{kind:'session_created',title:'Example',origin}]);
  const start = (turnId,text) => ({kind:'turn_started',turnId,text,context:'',userStarted:true});
  const reply = (turnId,text) => ({kind:'assistant_message',turnId,content:[{type:'text',text}],stopReason:'end_turn',usage:{contextTokens:1,outputTokens:1},model:'example'});
  const end = turnId => ({kind:'turn_ended',turnId,status:'completed',reason:''});
  function announced(id,text) {
    create(id,{kind:'cron',jobId:id,scheduledFor:epoch.toISOString()});
    log.append(id,[start(id,'Report changes'),reply(id,text),end(id)]);
    const ended=log.read(id).at(-1);
    const alert=alertFor(ended,()=>log.readForReply(ended));
    assert.deepEqual(alert,alertFor(ended,()=>log.read(id)));
    return alert?.detail ?? null;
  }
  assert.equal(announced('quiet','Nothing to report.'),null);
  assert.ok(announced('control','Nothing to report. Fire'));
  const text='Nothing to report. 火';
  witness('N1',announced('alarm',text),text,null);

  // The only engine callbacks needed to advance a fresh interval.
  const routines=new Routines({db,secrets,logger:{error(e){throw Error(e)}},engine:{
    createSession(_,origin){create('interval',origin);return 'interval'},
    post(id,prompt,turnId){log.append(id,[start(turnId,prompt)]);return 'started'}
  }});
  const schedule={kind:'interval',everySeconds:60};
  const saved=routines.create({title:'A',prompt:'a',schedule},new Date(+epoch+59999));
  const now=new Date(+epoch+120000);
  const written=writeSchedule(scheduleDraftOf(saved.schedule));
  const first=previewOf(written,now,new Date(saved.nextRunAt)).runs[0];
  routines.tick(now);
  const next=routines.get(saved.id).nextRunAt;
  assert.equal(next,slotsAt(schedule,saved.nextRunAt,now).next);
  assert.equal(next,'2026-01-01T00:02:59.999Z');
  witness('R1',first.toISOString(),next,'2026-01-01T00:03:00.000Z');

  create('parent',{kind:'chat'});
  log.append('parent',[start('request','Remind me weekly')]);
  const source={message:log.read('parent').at(-1).seq};
  const reminders=new Reminders({db,secrets,owner:'x',owns:()=>true,meetings:null,sources:{}});
  const signal=new AbortController().signal;
  const act=async (action,at)=>(await reminders.act('bot','parent',action,signal,at)).items[0];
  const plan={source,kind:'remind',label:'Weekly',owner:'bot',timezone:'America/Chicago',
    at:Date.parse('2026-03-01T08:30:00Z'),repeat:[0]};
  const done=({id,version,due})=>act({id,version,kind:'done'},due);
  const originalPlan=await act({kind:'save',plan},plan.at-1);
  const gap=await done(originalPlan);
  assert.equal(new Date(gap.due).toISOString(),'2026-03-08T08:00:00.000Z');
  const afterGap=await done(gap);
  witness('R4',new Date(afterGap.due).toISOString(),'2026-03-15T07:30:00.000Z','2026-03-15T08:00:00.000Z');
  create('main',{kind:'call',parentSessionId:'parent'});
  log.append('main',[{...start('a','Work on it'),voiceCall:'standard'}]);
  create('aside',{kind:'call',parentSessionId:'parent',during:'main'});
  const exact='x'.repeat(3994);
  log.append('aside',[{...start('b',exact),voiceCall:'standard'}]);
  const lines=linesOf(log.read('aside'));
  assert.equal(Buffer.byteLength(lines[0]),4000);
  assert.equal(newest([lines[0].slice(1)],4000).length,3999);
  // Subscribe after pending wakes, so no unrelated reporting tasks run.
  await Promise.resolve();
  const calls=new VoiceCalls({db,log,words,engine:{useCalls(){}},secrets});
  const note=calls.meanwhile('main');
  assert.ok(note.includes(newest(lines,4000)));
  witness('V1',note.includes('User: '+exact),true,false);
  log.append('aside',[end('b')]);
  log.append('main',[{kind:'turn_steered',turnId:'a',text:note}]);
  log.append('aside',[{...start('c','x'.repeat(16)),voiceCall:'standard'},reply('c','y'.repeat(3972))]);
  const pair=linesOf(log.read('aside').slice(-2));
  assert.equal(Buffer.byteLength(pair[0]),22);
  assert.equal(Buffer.byteLength(pair[1]),3977);
  const size=Buffer.byteLength(newest(pair,4000));
  assert.ok(calls.meanwhile('main').includes(newest(pair,4000)));
  await Promise.resolve();
  await calls.close();
  witness('V2',Math.max(0,size-4000),0,1);

  const answer='a'.repeat(448)+'😀b';
  assert.ok(answer.isWellFormed());
  witness('M1',forChat(answer).isWellFormed(),true,false);
  const notes=new MeetingNotes(secrets);
  notes.add([{id:1,speaker:'Sam',text:'Hi'}]);
  const complete=async()=>reply('m','b'.repeat(15999)+'😀');
  const long=await notes.ask({complete},{name:'S',question:null},new AbortController().signal);
  witness('M2',long.isWellFormed(),true,false);

  // Replay a legal repeated random draw. Real production JS with an in-memory IDB implementation.
  globalThis.indexedDB=indexedDB;
  const original=Object.getOwnPropertyDescriptor(crypto,'getRandomValues');
  let draws=0;
  Object.defineProperty(crypto,'getRandomValues',{configurable:true,value:bytes=>bytes.fill(draws++<2?0:1)});
  try {
    async function save(data) {
      const f=new File([data],'a.txt');
      const result=await checkFile(f);
      assert.ok(result.ok);
      return keepFile(result.file,f.slice(0));
    }
    const a=await save('A');
    assert.equal(await findFile(a),'QQ==');
    const b=await save('B');
    witness('A1',[a===b,await findFile(a),await findFile(b)],[false,'QQ==','Qg=='],[true,'Qg==','Qg==']);
  } finally {
    if (original) Object.defineProperty(crypto,'getRandomValues',original);
    else delete crypto.getRandomValues;
    delete globalThis.indexedDB;
  }
  const workspace=new Workspace(temp);
  const files=new Attachments(workspace);
  const draw=nodeCrypto.randomBytes;
  try {
    let attempts=0;
    nodeCrypto.randomBytes=(n,...args)=>n===4&&!args.length&&attempts++<2?Buffer.alloc(4):draw(n,...args);
    syncBuiltinESMExports();
    const one=await files.save('a.txt',Buffer.from('A'));
    const read=async path=>(await workspace.read(path,100)).bytes.toString();
    assert.equal(await read(one),'A');
    const two=await files.save('a.txt',Buffer.from('B'));
    witness('A2',[one===two,await read(one),await read(two)],[false,'A','B'],[true,'B','B']);
  } finally {
    nodeCrypto.randomBytes=draw;
    syncBuiltinESMExports();
  }
} finally {
  db.close();
  rmSync(temp,{recursive:true,force:true});
}
assert.deepEqual(failures,[], 'Violated contracts: '+failures.join(', '));
