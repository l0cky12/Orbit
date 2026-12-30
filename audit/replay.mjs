import assert from 'node:assert/strict';
import {addEvents as desktop,emptyChat} from '../app/src/native/events.ts';
import {addEvents as mobile,emptyTranscript} from '../apps/mobile/src/state/transcript.ts';

const jobs=['a','b'].map(turnId=>[
  {turnId,kind:'turn_started',text:'Question '+turnId},
  {turnId,kind:'assistant_message',model:'m',content:[{type:'text',text:'Reply '+turnId}]},
  {turnId,kind:'turn_ended',reason:'',status:'completed'}
]);
function* weave(a,b){
  if(!a.length||!b.length){yield [...a,...b];return}
  for(const tail of weave(a.slice(1),b))yield [a[0],...tail];
  for(const tail of weave(a,b.slice(1)))yield [b[0],...tail];
}
for(const [name,initial,reduce] of [['desktop',emptyChat,desktop],['mobile',emptyTranscript,mobile]]){
  let cases=0;
  for(const order of weave(...jobs)){
    const rows=order.map((event,i)=>({...event,seq:2*i+1,at:new Date(1700000000000+i*1000).toISOString()}));
    const replay=reduce(initial,rows);
    assert.ok((replay.items??replay.entries).length>=4);
    for(let mask=0;mask<32;mask++){
      let state=initial,from=0;
      for(let end=1;end<=6;end++){
        if(end<6 && !(mask&(1<<(end-1))))continue;
        state=reduce(state,rows.slice(from,end));
        from=end;
      }
      assert.deepEqual(state,replay,name+' mask '+mask+' '+order.map(e=>e.turnId).join(''));
      cases++;
    }
  }
  assert.equal(cases,640);
  console.log('H7',name,cases,'interleaving/partition pairs, ordered chunks equal full replay.');
}
