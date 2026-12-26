#!/usr/bin/env node
/**
 * Stands in for the sidecar in sidecar/tailnet, which needs Go and a control server. It speaks the same lines.
 * Its page takes the sign-in: `<url>?login=…&tailnet=…`, plus `&approval=1` for a tailnet where an admin must approve.
 * `GET /approve`, `/expire` and `/crash` on the same server change a device that runs. An expired device still has its key. After `/offline`, it cannot sign out.
 * While the file `hold-page` is in the home, it has no page yet.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const option = (name) => process.argv[process.argv.indexOf(name) + 1];
const folder = option('--dir');
const saved = join(folder, 'state.json');
const note = (what) => appendFileSync(join(folder, '..', '..', 'fake-tailnet.jsonl'), `${JSON.stringify(what)}\n`);
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);

let self = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : null;
let pages = 0;
let isOffline = false;
const device = (name) => ({ name, dnsName: `${name}.${self.tailnet}`, addresses: ['100.64.0.1'], os: 'linux', online: true });

const server = createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://fake');
  if (pathname === '/crash') process.exit(3);
  if (pathname === '/expire') {
    save({ ...self, isExpired: true });
    say({ event: 'needs_login' });
  }
  if (pathname === '/offline') isOffline = true;
  if (pathname === '/approve') say({ event: 'running', self });
  if (pathname.startsWith('/a/')) {
    save({ login: searchParams.get('login'), tailnet: searchParams.get('tailnet') });
    say({ event: searchParams.has('approval') ? 'needs_approval' : 'running', self });
  }
  response.end('done');
});

function save(next) {
  self = next;
  writeFileSync(saved, JSON.stringify(self));
}
function showPage() {
  if (existsSync(join(folder, '..', '..', 'hold-page'))) return void setTimeout(showPage, 20);
  say({ event: 'needs_login', url: `http://127.0.0.1:${server.address().port}/a/${++pages}` });
}

const ANSWERS = {
  status: () => ({ magicDNS: true, health: [], self: device(option('--hostname')), devices: [{ ...device('server'), nodeKey: 'left-out' }] }),
  check_host: ({ host, port }) => ({ device: device(host), port, reachable: true, latencyMs: 4 }),
  ping: ({ host }) => ({ device: device(host), reachable: true, latencyMs: 3, path: 'direct' }),
  dns_query: ({ name, type }) => ({ name, type, code: 'NOERROR', answers: ['100.64.0.1'] }),
  login: () => showPage(),
  logout: () => self && note({ loggedOut: self.login }),
};

server.listen(0, '127.0.0.1', () => {
  writeFileSync(join(folder, 'port'), String(server.address().port));
  note({ args: process.argv.slice(2), env: Object.keys(process.env) });
  if (self && !self.isExpired) return say({ event: 'running', self });
  say({ event: 'needs_login' });
  showPage();
});
createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === 'logout' && isOffline) say({ id, error: 'no connection' });
    else say({ id, result: ANSWERS[method](params) ?? {} });
  })
  .on('close', () => process.exit(0));
