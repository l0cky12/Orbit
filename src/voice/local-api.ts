import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { OfflineRouteRefused } from './call-mode.js';

export function loopbackUrl(address: string): URL {
  const url = new URL(address);
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new OfflineRouteRefused('Offline calls need an Ollama server on this computer. Set its base URL to a loopback address.');
  }
  return url;
}

/** Bypass the global fetch dispatcher and any environment proxy. Node's HTTP client does not follow redirects. */
export function sendLocal(address: string, { method, headers, body, signal }: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
  const url = loopbackUrl(address);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const invalid = () => new OfflineRouteRefused('The local Ollama server returned an invalid HTTP response. Check that the base URL points to Ollama.');
    request(url, { method, headers, agent: false, signal }, (reply) => {
      const status = reply.statusCode ?? 0;
      if (status < 200 || status > 599) {
        reply.destroy();
        reject(invalid());
        return;
      }
      if (status >= 300 && status < 400) {
        reply.destroy();
        reject(new OfflineRouteRefused('The local Ollama server redirected the request. Set its base URL to the direct Ollama address.'));
        return;
      }
      const noBody = status === 204 || status === 205;
      if (noBody) reply.resume();
      resolve(new Response(noBody ? null : Readable.toWeb(reply), { status }));
    }).on('upgrade', (_reply, socket) => {
      socket.destroy();
      reject(invalid());
    }).on('error', reject).end(body);
  });
}
