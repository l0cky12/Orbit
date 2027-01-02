import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Command, Reply } from '../src/redis';

export const REDIS_TOKEN = 'placeholder-redis-token';

/** Runs commands the way Redis does. tests/store.spec.ts compares it with a real Redis. */
export function memoryRedis(): (commands: Command[]) => Promise<Reply[]> {
  const keys = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = keys.get(key);
    if (entry && entry.expiresAt <= Date.now()) keys.delete(key);
    return keys.get(key);
  };
  const run = ([name, key, ...rest]: string[]): Reply => {
    if (!name || key === undefined) throw new Error('a command needs a key');
    const entry = live(key);
    switch (name) {
      case 'GET':
        return entry?.value ?? null;
      case 'PTTL':
        if (!entry) return -2;
        return entry.expiresAt === Infinity ? -1 : entry.expiresAt - Date.now();
      case 'DEL':
        return [key, ...rest].filter((one) => live(one) && keys.delete(one)).length;
      case 'INCR': {
        const value = String(Number(entry?.value ?? 0) + 1);
        keys.set(key, { value, expiresAt: entry?.expiresAt ?? Infinity });
        return Number(value);
      }
      case 'SET': {
        const [value = '', ...options] = rest;
        let expiresAt = Infinity;
        for (let i = 0; i < options.length; i++) {
          if (options[i] === 'NX' && entry) return null;
          else if (options[i] === 'XX' && !entry) return null;
          else if (options[i] === 'KEEPTTL') expiresAt = entry?.expiresAt ?? Infinity;
          else if (options[i] === 'EX') expiresAt = Date.now() + Number(options[++i]) * 1000;
          else if (options[i] === 'PX') expiresAt = Date.now() + Number(options[++i]);
          else if (options[i] !== 'NX' && options[i] !== 'XX') throw new Error(`unknown option ${options[i]}`);
        }
        keys.set(key, { value, expiresAt });
        return 'OK';
      }
      default:
        throw new Error(`unknown command ${name}`);
    }
  };
  return async (commands) => commands.map((command) => run(command.map(String)));
}

/** The HTTP service of Upstash in front of `exec`. Set `refuse` to fail the calls that it matches. */
export async function startUpstash(exec: (commands: Command[]) => Promise<Reply[]>) {
  const upstash = { url: '', refuse: (() => false) as (commands: Command[]) => boolean, close: () => void server.close() };
  const server = createServer(async (request, response) => {
    const answer = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    let text = '';
    for await (const chunk of request.setEncoding('utf8')) text += chunk;
    if (request.headers.authorization !== `Bearer ${REDIS_TOKEN}`) return answer(401, { error: 'WRONGPASS' });
    if (request.method !== 'POST' || request.url !== '/multi-exec') return answer(405, { error: 'ERR method' });
    const commands = JSON.parse(text) as Command[];
    if (upstash.refuse(commands)) return answer(400, { error: `ERR ${text}` });
    return answer(200, (await exec(commands)).map((result) => ({ result })));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  upstash.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return upstash;
}
