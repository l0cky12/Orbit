import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { isIP } from 'node:net';
import { connect, type TLSSocket } from 'node:tls';
import { Agent } from 'undici';
import { BoxError } from './types.js';

const ANSWER_WITHIN_MS = 10_000;

/** A VM server, and the connection that accepts its certificate when the user trusted exactly that one. */
export type Server = { origin: string; dispatcher?: Agent };

/** Reads the certificate and sends nothing. */
async function certificateOf(origin: string): Promise<{ isTrusted: boolean; certificate: X509Certificate }> {
  const { hostname, port } = new URL(origin);
  const host = hostname.replace(/^\[|\]$/g, '');
  let socket: TLSSocket | undefined;
  try {
    socket = connect({ host, port: Number(port || 443), rejectUnauthorized: false, ...(isIP(host) === 0 && { servername: host }) });
    await once(socket, 'secureConnect', { signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
    const certificate = socket.getPeerX509Certificate();
    if (!certificate) throw new Error('no certificate');
    return { isTrusted: socket.authorized, certificate };
  } catch {
    throw new BoxError('host_unreachable', 'Cannot reach the VM server over HTTPS. Check that it is on, and check the address and the port.');
  } finally {
    socket?.destroy();
  }
}

/** The SHA-256 fingerprint of a certificate that this computer does not trust, or null when it does. */
export async function unknownCertificate(origin: string): Promise<string | null> {
  const { isTrusted, certificate } = await certificateOf(origin);
  return isTrusted ? null : certificate.fingerprint256;
}

export async function reach(origin: string, trusted?: string): Promise<Server> {
  const { isTrusted, certificate } = await certificateOf(origin);
  if (isTrusted) return { origin };
  if (trusted === undefined) throw new BoxError('host_denied', 'This computer does not trust the certificate of the VM server. Add the host again, and compare its fingerprint.');
  if (trusted !== certificate.fingerprint256) throw new BoxError('host_denied', 'The VM server has another certificate than the one that you trusted. If you renewed it, add the host again with the same name and address.');
  return {
    origin,
    dispatcher: new Agent({
      connect: {
        ca: certificate.toString(),
        allowPartialTrustChain: true,
        /* The user trusted this one certificate, whatever name is in it. */
        checkServerIdentity: (_, { fingerprint256 }) => (fingerprint256 === trusted ? undefined : new Error('another certificate')),
      },
    }),
  };
}
