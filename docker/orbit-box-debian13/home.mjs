import { createRemoteJWKSet } from 'jose';
import { connectVerifier } from '../../packages/cloud-control-plane/src/connect-token.ts';
import { ApiClient } from '../../dist/client.js';
import { forwardHome } from '../../dist/home/gateway.js';

export function managedHome({ home, accountId, boxId, issuer, privateHomeCli }) {
  const origin = new URL(issuer);
  if (!accountId || !boxId || issuer !== origin.origin || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) {
    throw new Error('The Skydocked Cloud workspace needs its account, box and trusted issuer.');
  }
  const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', issuer));
  const verify = connectVerifier({ keys, issuer, boxId });
  return async (request, response) => {
    const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    const principal = token && await verify(token, request.method + ' ' + request.url).catch(() => null);
    if (!principal || principal.accountId !== accountId) return response.writeHead(401).end();
    if (response.destroyed) return;
    try {
      await forwardHome(ApiClient.local(home), request, response, true, privateHomeCli);
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Skydocked Cloud is reconnecting to your workspace.' }));
    }
  };
}
