import { Agent, createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { BlockList, connect, isIP, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import { guardedLookup, isPublicAddress, systemResolve } from '../link-preview.js';

export type ProxyRoute = (destination: { host: string; port: number }) => Duplex | undefined;

export type PublicProxy = { url: string; disconnect(): void; close(): void };

const HOP_HEADERS = ['proxy-connection', 'proxy-authorization', 'trailer'];
const endToEnd = (headers: IncomingHttpHeaders) => Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_HEADERS.includes(name)));

/** A computer can have a public address of its own, and neighbours with public addresses. Those are local too. */
export function isBrowsable(address: string, interfaces = networkInterfaces()): boolean {
  if (!isPublicAddress(address)) return false;
  const local = new BlockList();
  for (const { cidr, family } of Object.values(interfaces).flatMap((addresses) => addresses ?? [])) {
    const [network = '', prefix] = cidr?.split('/') ?? [];
    if (prefix !== undefined) local.addSubnet(network, Number(prefix), family === 'IPv4' ? 'ipv4' : 'ipv6');
  }
  return !local.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
}

export async function startPublicProxy(isAllowed: (address: string) => boolean, route?: ProxyRoute, socketPath?: string): Promise<PublicProxy> {
  const lookup = guardedLookup(systemResolve, isAllowed);
  // Node does not call `lookup` for a host that is already an address.
  const isRefused = (host: string) => isIP(host) !== 0 && !isAllowed(host);
  const sockets = new Set<Duplex>();
  let offline = false;
  // Keep the port reserved until the browser exits. A different session
  // must never take over the proxy address of a disconnected window.
  const disconnect = () => {
    offline = true;
    for (const socket of sockets) socket.destroy();
  };
  const track = <Socket extends Duplex>(socket: Socket): Socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    return socket;
  };

  // Each request gets one upstream connection. Never retry a request on a different route.
  const routed = (host: string, port: number) => route?.({ host, port });
  const server = createServer((request, response) => {
    const url = URL.parse(request.url ?? '');
    const host = url ? bareHost(url.hostname) : '';
    if (url?.protocol !== 'http:' || isRefused(host)) return void request.socket.destroy();
    let agent: Agent | false = false;
    const port = Number(url.port || 80);
    try {
      const far = routed(host, port);
      if (far) {
        agent = new Agent();
        agent.createConnection = () => track(far);
        response.once('close', () => far.destroy());
      }
    } catch {
      return void request.socket.destroy();
    }
    const upstream = httpRequest({ host, port: url.port || 80, path: url.pathname + url.search, method: request.method, headers: endToEnd(request.headers), lookup, agent }, (answer) => {
      try {
        response.writeHead(answer.statusCode ?? 502, endToEnd(answer.headers));
      } catch {
        // Node accepts answers that it refuses to send on, such as one with the status 000.
        return void request.socket.destroy();
      }
      answer.pipe(response);
      answer.once('error', () => response.destroy());
    });
    upstream.once('error', () => request.socket.destroy());
    response.once('close', () => upstream.destroy());
    request.pipe(upstream);
  });
  server.on('connection', socket => offline ? socket.destroy() : track(socket));
  server.on('connect', (request, client: Duplex, head: Buffer) => {
    const url = URL.parse(`https://${request.url}`);
    const host = url ? bareHost(url.hostname) : '';
    client.on('error', () => client.destroy());
    if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash || isRefused(host)) return void client.destroy();
    const port = Number(url.port || 443);
    let far: Duplex | undefined;
    try {
      far = routed(host, port);
    } catch {
      return void client.destroy();
    }
    const upstream = track(far ?? connect({ host, port, lookup }));
    const ready = () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    };
    if (far) ready();
    else upstream.once('connect', ready);
    upstream.on('error', () => client.destroy());
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    if (socketPath) server.listen(socketPath, resolve);
    else server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: socketPath ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    disconnect,
    close: () => {
      server.close();
      disconnect();
    },
  };
}

const bareHost = (hostname: string) => hostname.replace(/^\[|\]$/g, '');
