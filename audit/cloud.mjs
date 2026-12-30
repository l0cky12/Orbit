import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Store} from '../packages/cloud-control-plane/src/store.ts';
import {Boxes} from '../packages/cloud-control-plane/src/boxes.ts';
import {hetznerProvider} from '../packages/cloud-control-plane/src/providers/hetzner.ts';

// An accepted request outlives its transport. Reads always return the exact
// committed list. No real infrastructure, DNS writes, or account data.
for(const late of [false,true]){
  const store=new Store(':memory:','test');
  let queued,actual=null,requests=0;
  const server=createServer(async(req,res)=>{
    requests++;
    const url=new URL(req.url,'http://localhost');
    if(req.method==='GET' && url.pathname==='/v1/servers'){
      assert.match(url.searchParams.get('name'),/^orbit-box-[a-z0-9]+$/);
      if(queued)assert.equal(url.searchParams.get('name'),queued.name);
      res.end(JSON.stringify({servers:actual?[actual]:[]}));
    }else if(req.method==='POST' && url.pathname==='/v1/servers'){
      let body='';
      for await(const part of req)body+=part;
      queued={name:JSON.parse(body).name,id:1,status:'running',public_net:{ipv4:{ip:'192.0.2.1'}}};
      res.destroy(); // no response reaches the caller
    }else if(req.method==='DELETE' && url.pathname.includes('/rrsets/')){
      res.writeHead(404).end();
    }else if(req.method==='DELETE' && url.pathname==='/v1/servers/1'){
      actual=null;
      res.end('{}');
    }else if(req.method==='GET' && url.pathname==='/v1/servers/actions'){
      res.end(JSON.stringify({actions:[{command:'delete_server',status:'success',resources:[{id:1}]}],meta:{pagination:{next_page:null}}}));
    }else assert.fail(req.method+' '+url.pathname);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const provider=hetznerProvider({HETZNER_API_ORIGIN:'http://127.0.0.1:'+server.address().port,
      HETZNER_API_TOKEN:'fixture',HETZNER_DNS_ZONE:'example.invalid',HETZNER_SERVER_TYPE:'test',HETZNER_LOCATION:'test'},
      {issuer:'example.invalid',image:'test',port:1234},0,async()=>true);
    const {id}=store.addAccount('user@example.invalid','test');
    store.replaceSubscriptions(id,[{id:'sub',plan:'starter',status:'active',endsAt:null}]);
    const boxes=new Boxes({store,provider,plans:[{id:'starter',name:'Starter',boxes:1,priceIds:['test']}],confirm:async()=>{}});
    boxes.create(id,'demo');
    await boxes.idle();
    const [box]=boxes.list(id);
    assert.equal(box.status,'failed');
    assert.equal(queued.name,'orbit-box-'+box.id);
    if(!late)actual=queued;
    boxes.remove(id,box.id);
    await boxes.idle();
    assert.deepEqual(boxes.list(id),[]);
    assert.equal(actual,null);
    if(late)actual=queued;
    const before=requests;
    for(let i=0;i<3;i++){
      boxes.sweep();boxes.audit();await boxes.idle();
      assert.deepEqual(store.accountsWithBoxes(),[]);
      assert.equal(requests,before);
    }
    assert.equal(actual!==null,late);
    console.log('H8',late?'DISPROVEN late create survives removal':'control early create removed','requests',requests,'post-removal calls',requests-before);
  }finally{store.close();server.close();server.closeAllConnections()}
}
