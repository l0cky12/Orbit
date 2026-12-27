import { createServer } from 'node:http';
createServer(async (req,res) => {
  if (req.method==='GET') return res.writeHead(200,{'content-type':'application/json'}).end('{"data":[]}');
  let body='';
  for await (const chunk of req) body+=chunk;
  const {messages}=JSON.parse(body);
  const denied=messages.at(-1).role==='tool';
  console.log(JSON.stringify({role:messages.at(-1).role,denied,chief:messages[0].content.includes('Chief of Staff'),call:messages[0].content.includes('live voice call')}));
  const delta=process.env.SCENARIO==='interrupt' ? {content:'Bring a leash and some water for Pepper so you can enjoy the walk together in the park.'} : denied ? {content:'I left the file alone.'} : {tool_calls:[{index:0,id:'write-once',function:{name:'write_file',arguments:JSON.stringify({path:'walk.txt',content:'fixture'})}}]};
  const data={model:'fixture',choices:[{index:0,delta,finish_reason:delta.content?'stop':'tool_calls'}]};
  res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n');
}).listen(19675,'127.0.0.1');
