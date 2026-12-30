import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';

// Choose two legitimate UUIDv4 samples at the teammate enqueue site only.
const original=crypto.randomUUID;
let index=0;
crypto.randomUUID=function(...args){
  const stack=new Error().stack.replaceAll('\\','/');
  if(stack.includes('/multi-agent/inbox.js:') && stack.includes('/multi-agent/orchestrator.js:') && stack.includes('sendToAgent')){
    const sample=process.env.REPEAT==='yes'?1:++index;
    console.log('fixture teammate draw '+sample);
    return 'd098bc98-a556-4036-8eaf-12f75310aab'+sample;
  }
  return original.apply(this,args);
};
syncBuiltinESMExports();
await import('../dist/main.js');
