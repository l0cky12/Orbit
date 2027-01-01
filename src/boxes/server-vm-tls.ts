import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { isIP } from 'node:net';
import { connect, type ConnectionOptions, type PeerCertificate, type TLSSocket } from 'node:tls';
import { Agent } from 'undici';
import type { Dial } from '../home-route.js';
import { BoxError } from './types.js';

const ANSWER_WITHIN_MS = 10_000;

/** A VM server, and the connection that accepts its certificate when the user trusted exactly that one. */
export type Server = { origin: string; dispatcher?: Agent };

/** Reads the certificate and sends nothing. */
async function certificateOf(origin: string, dial?: Dial): Promise<{ isTrusted: boolean; certificate: X509Certificate }> {
  const { hostname, port } = new URL(origin);
  const host = hostname.replace(/^\[|\]$/g, '');
  let socket: TLSSocket | undefined;
  try {
    const at = { host, port: Number(port || 443) };
    socket = connect({ ...(dial ? { socket: dial(at) } : at), rejectUnauthorized: false, ...(isIP(host) === 0 && { servername: host }) });
    await once(socket, 'secureConnect', { signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
    const certificate = socket.getPeerX509Certificate();
    if (!certificate) throw new Error('no certificate');
    return { isTrusted: socket.authorized, certificate };
  } catch (error) {
    if (error instanceof BoxError) throw error;
    throw new BoxError('host_unreachable', 'Cannot reach the VM server over HTTPS. Check that it is on, and check the address and the port.');
  } finally {
    socket?.destroy();
  }
}

/** The SHA-256 fingerprint of a certificate that this computer does not trust, or null when it does. */
export async function unknownCertificate(origin: string, dial?: Dial): Promise<string | null> {
  const { isTrusted, certificate } = await certificateOf(origin, dial);
  return isTrusted ? null : certificate.fingerprint256;
}

/** Gives undici a connection that goes through `dial`, and checks the certificate as undici does without it. */
const through = (dial: Dial, trust: ConnectionOptions) => new Agent({
  connect: ({ hostname, port }, done) => {
    const host = hostname.replace(/^\[|\]$/g, '');
    try {
      const socket = connect({ socket: dial({ host, port: Number(port || 443) }), ALPNProtocols: ['http/1.1'], ...(isIP(host) === 0 && { servername: host }), host, ...trust });
      const late = setTimeout(() => socket.destroy(), ANSWER_WITHIN_MS);
      /* A connector that refuses closes the connection without an error. */
      const fail = (error?: Error | boolean) => {
        clearTimeout(late);
        socket.off('close', fail).off('error', fail);
        done(error instanceof Error ? error : new Error('the connection was closed'), null);
      };
      socket.once('close', fail).once('error', fail).once('secureConnect', () => {
        clearTimeout(late);
        socket.off('close', fail).off('error', fail);
        done(null, socket);
      });
    } catch (error) {
      done(error as Error, null);
    }
  },
});

export async function reach(origin: string, trusted?: string, dial?: Dial): Promise<Server> {
  const { isTrusted, certificate } = await certificateOf(origin, dial);
  if (isTrusted) return dial ? { origin, dispatcher: through(dial, {}) } : { origin };
  if (trusted === undefined) throw new BoxError('host_denied', 'This computer does not trust the certificate of the VM server. Add the host again, and compare its fingerprint.');
  if (trusted !== certificate.fingerprint256) throw new BoxError('host_denied', 'The VM server has another certificate than the one that you trusted. If you renewed it, add the host again with the same name and address.');
  const trust = {
    ca: certificate.toString(),
    allowPartialTrustChain: true,
    /* The user trusted this one certificate, whatever name is in it. */
    checkServerIdentity: (_: string, { fingerprint256 }: PeerCertificate) => (fingerprint256 === trusted ? undefined : new Error('another certificate')),
  };
  return { origin, dispatcher: dial ? through(dial, trust) : new Agent({ connect: trust }) };
}
