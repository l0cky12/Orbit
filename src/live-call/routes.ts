import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { EventLog } from '../events.js';
import { addRoutes, hasToken, isLocal, ok } from '../http.js';
import type { Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import type { Calls } from './calls.js';
import { calledSession } from './path.js';

const MAX_MESSAGE_BYTES = 65_536;

type CallDeps = { calls: Calls; log: Pick<EventLog, 'hasSession'>; token: string; logger: Pick<Logger, 'error'> };
type Refusal = { status: number; error: string };

function sessionToCall(incoming: IncomingMessage, { log, token }: CallDeps): string | Refusal {
  if (!isLocal(incoming) || !hasToken(incoming, token)) return { status: 401, error: 'send the token from the daemon home as a Bearer token' };
  const id = calledSession(incoming);
  return id !== null && log.hasSession(id) ? id : { status: 404, error: 'there is no such session' };
}

function refuse(socket: Duplex, { status, error }: Refusal): void {
  const body = JSON.stringify({ error });
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`, () => socket.destroy());
}

export function addCallRoutes(server: Server, deps: CallDeps): void {
  const sockets = new WebSocketServer({ noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: MAX_MESSAGE_BYTES });
  addRoutes(server, [['GET', '/v1/calls', () => ok({ calls: deps.calls.list() })]]);
  server.on('upgrade', (incoming, socket, head) => {
    socket.on('error', () => socket.destroy());
    try {
      const session = sessionToCall(incoming, deps);
      if (typeof session !== 'string') return refuse(socket, session);
      sockets.handleUpgrade(incoming, socket, head, (caller) => deps.calls.start(session, caller));
    } catch (error) {
      deps.logger.error('a call could not start', describeError(error));
      socket.destroy();
    }
  });
}
