// A stand-in chat model that streams at a fixed speed. TTFT_MS and TOKENS_PER_S are assumptions, not measurements of a provider.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const { TTFT_MS = '400', TOKENS_PER_S = '80', MODEL_LOG = '/dev/stdout', MODEL_PORT = '19675' } = process.env;
const ANSWERS = [
  [/when is the party/i, 'On Friday. We moved it from Thursday during the call.'],
  [/hear me/i, 'Yes, I can hear you. What do you need?'],
  [/pack for a walk/i, 'Bring a leash, some water and a few treats. A towel helps too if the grass is wet.'],
  [/dog's name/i, "Your dog's name is Pepper. Is there anything you want to plan for the walk?"],
  [/raining/i, 'Take a rain jacket and keep the walk short. Pepper may want a towel afterwards.'],
  [/dry your paws|dry her paws|dry/i, 'Press a towel gently around each paw. Check between the toes for mud before you finish.'],
];
const log = (entry) => appendFileSync(MODEL_LOG, `${JSON.stringify({ at: Date.now() / 1000, ...entry })}\n`);

createServer(async (request, response) => {
  if (request.method === 'GET') return response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
  let body = '';
  for await (const chunk of request) body += chunk;
  if (request.url === '/api/show') return response.writeHead(200, { 'content-type': 'application/json' }).end('{"capabilities":["completion"]}');
  const { messages } = JSON.parse(body);
  writeFileSync(`${process.env.HOME}/last-request.json`, body);
  const last = messages.at(-1);
  const heard = typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
  const said = heard.replace(/^\[\d\d:\d\d:\d\d\] /, '').split('</context>').at(-1).trim();
  log({ step: 'asked', said: said.slice(0, 200), bytes: body.length });
  const answer = messages[0].content.startsWith('You write the report of a voice call') ? '## Facts\n- The gate code is 4719.\n- The party is on Friday.\n\n## Corrections\n- Friday replaced Thursday.\n\n## Open questions\n- Order the cake.\n\n## Where we left off\n- Packing for a walk with Pepper.' : (ANSWERS.find(([words]) => words.test(said))?.[1] ?? 'Sorry, say that again?');
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (choice) => response.write(`data: ${JSON.stringify({ model: 'fixture', choices: [choice] })}\n\n`);
  if (heard !== 'Reply with only the word ready.') await wait(Number(TTFT_MS));
  log({ step: 'first' });
  const tokens = answer.match(/\s*\S{1,5}/g) ?? [];
  for (const [at, content] of tokens.entries()) {
    if (at) await wait(1000 / Number(TOKENS_PER_S));
    if (response.destroyed) return;
    send({ index: 0, delta: { content } });
  }
  log({ step: 'last', tokens: tokens.length });
  send({ index: 0, delta: {}, finish_reason: 'stop' });
  response.end('data: [DONE]\n\n');
}).listen(Number(MODEL_PORT), '127.0.0.1');
