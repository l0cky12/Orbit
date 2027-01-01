import { createReadStream, readFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { connect } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { pipeline } from 'node:stream';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { createRelay } from '../../apps/mobile/relay/orbit-relay.mjs';
import { isValidTicket } from '../../dist/boxes/ticket.js';
import { managedHome } from './home.mjs';
import { botScreens } from './screens.mjs';

const home = process.env.AGENTD_HOME;
const port = Number(process.env.ORBIT_BOX_PORT);
const screen = join(process.env.ORBIT_RUN, 'vnc.sock');
const viewer = '/opt/novnc';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.oga': 'audio/ogg',
};

const managed = process.env.ORBIT_HOME_ACCOUNT_ID === undefined ? null : managedHome({
  home,
  accountId: process.env.ORBIT_HOME_ACCOUNT_ID,
  boxId: process.env.ORBIT_BOX_ID,
  issuer: process.env.ORBIT_CLOUD_ISSUER,
  privateHomeCli: process.env.ORBIT_PRIVATE_HOME_CLI === '1',
});
const screens = managed ? null : botScreens(process.env.ORBIT_RUN);
const relay = managed ? null : createRelay({ home });
const sockets = new WebSocketServer({ noServer: true });

const screenAnswers = () =>
  new Promise((resolve) => {
    const socket = connect(screen, () => {
      socket.destroy();
      resolve(true);
    }).on('error', () => resolve(false));
  });

function agentdAnswers() {
  return new Promise((resolve) => {
    try {
      const { url } = JSON.parse(readFileSync(join(home, 'endpoint.json'), 'utf8'));
      get(`${url}/identity?nonce=${'0'.repeat(64)}`, { agent: false, signal: AbortSignal.timeout(2_000) }, (answer) => resolve(answer.resume().statusCode === 200)).on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

async function sendHealth(response) {
  if (managed) {
    const agentd = await agentdAnswers();
    response.writeHead(agentd ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ agentd }));
    return;
  }
  const [agentd, desktop] = await Promise.all([agentdAnswers(), screenAnswers()]);
  response.writeHead(agentd && desktop ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ agentd, desktop }));
}

function sendViewerFile(path, response) {
  const file = normalize(path);
  const type = TYPES[extname(file)];
  if (type === undefined) return response.writeHead(404).end();
  const content = createReadStream(join(viewer, file));
  content.on('open', () => {
    response.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
    pipeline(content, response, () => {});
  });
  content.on('error', () => (response.headersSent ? response.destroy() : response.writeHead(404).end()));
}

const urlOf = (request) => (URL.canParse(request.url, 'http://box') ? new URL(request.url, 'http://box') : null);

const server = createServer((request, response) => {
  const path = urlOf(request)?.pathname ?? '';
  if (request.method === 'GET' && path === '/healthz') return void sendHealth(response);
  if (managed) return void managed(request, response);
  if (request.method === 'GET' && path.startsWith('/desktop/')) return sendViewerFile(path.slice('/desktop'.length), response);
  relay.emit('request', request, response);
});

server.on('upgrade', async (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  const url = urlOf(request);
  const bot = url?.searchParams.get('bot') ?? undefined;
  if (!screens || url?.pathname !== '/desktop/socket' || url.searchParams.getAll('bot').length > 1 ||
      !isValidTicket(readFileSync(join(home, 'token'), 'utf8').trim(), url.searchParams.get('ticket') ?? '', bot)) {
    return socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n');
  }
  let target = screen;
  if (bot !== undefined) {
    try {
      target = (await screens.ensure(bot)).socket;
    } catch {
      return socket.end('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\n');
    }
  }
  if (socket.destroyed) return;
  sockets.handleUpgrade(request, socket, head, (client) => {
    const stream = createWebSocketStream(client);
    pipeline(stream, connect(target), stream, () => stream.destroy());
  });
});

const loopback = managed && new URL(process.env.ORBIT_CLOUD_ISSUER).hostname === '127.0.0.1';
server.listen(port, loopback ? '127.0.0.1' : '0.0.0.0', () => console.log(`The bridge of this box listens on port ${port}.`));

if (screens) {
  const stop = () => {
    server.close();
    server.closeAllConnections();
    for (const client of sockets.clients) client.terminate();
    screens.stop();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
