import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../packages/cloud-control-plane/src/store.ts';
import {Billing,stripeClient} from '../packages/cloud-control-plane/src/billing.ts';

// A remote effect survives a lost response. Receipts may expire independently.
// Count actual HTTP POSTs and durable fixture records separately. No payments.
for(const fault of ['busy','disconnect'])for(const expire of [false,true]){
  const folder=mkdtempSync(join(tmpdir(),'orbit-effect-'));
  const path=join(folder,'store.sqlite');
  const store=new Store(path,'test');
  const writer=new DatabaseSync(path);
  const account=store.addAccount('user@example.invalid','test');
  const plan={id:'starter',name:'Starter',boxes:1,priceIds:['price_test']};
  const receipts=new Map(), customers=[], attempts=[], unexpected=[];
  let lose=fault==='disconnect';
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const path=new URL(req.url,'http://localhost').pathname;
    const reply=data=>{
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify(data));
    };
    if(req.method==='POST' && path==='/v1/customers'){
      const key=req.headers['idempotency-key'];
      attempts.push({key,body});
      if(!receipts.has(key)){
        const id='cus_'+(customers.length+1);
        customers.push({id,key});
        receipts.set(key,id);
      }
      if(lose)return res.destroy();
      return reply({id:receipts.get(key),object:'customer'});
    }
    if(req.method==='GET' && ['/v1/subscriptions','/v1/checkout/sessions'].includes(path))
      return reply({object:'list',data:[],has_more:false,url:path});
    if(req.method==='POST' && path==='/v1/checkout/sessions')
      return reply({id:'cs_test',url:'https://example.invalid/done'});
    unexpected.push([req.method,path]);
    res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const stripe=stripeClient('synthetic','http://127.0.0.1:'+server.address().port);
    const billing=new Billing({stripe,store,plans:[plan],webhookSecret:'test',origin:'https://example.invalid',onChange(){}});
    if(fault==='busy'){
      writer.exec('BEGIN IMMEDIATE');
      try{
        await assert.rejects(billing.checkout(account,plan),e=>e.errcode===5 && e.stack.includes('setCustomer'));
      }finally{writer.exec('ROLLBACK')}
    }else{
      await assert.rejects(billing.checkout(account,plan),e=>e.type==='StripeConnectionError');
    }
    assert.equal(customers.length,1);
    assert.equal(store.account(account.id).stripeCustomerId,null);
    const first=attempts.length;
    assert.ok(first>0);
    lose=false;
    if(expire)receipts.clear(); // arbitrary delay between checkout requests
    assert.equal(await billing.checkout(store.account(account.id),plan),'https://example.invalid/done');
    await billing.idle();
    assert.deepEqual(unexpected,[]);
    assert.equal(attempts.length,first+1);
    for(const attempt of attempts){
      assert.equal(attempt.key,'orbit-customer-'+account.id);
      assert.equal(attempt.body,attempts[0].body);
    }
    assert.equal(customers.length,expire?2:1);
    assert.equal(store.account(account.id).stripeCustomerId,customers.at(-1).id);
    console.log('H5',fault,'receipt',expire?'expired':'retained','same wire key, POSTs',first,'+ 1, customer records',customers.length);
  }finally{
    server.close();
    server.closeAllConnections();
    writer.close();
    store.close();
    rmSync(folder,{recursive:true,force:true,maxRetries:5});
  }
}
