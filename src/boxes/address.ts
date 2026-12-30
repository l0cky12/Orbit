export type HostAddress = { kind: 'unix'; path: string } | { kind: 'ssh'; target: string; port: string | null };

const SSH = /^ssh:\/\/((?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?\/?$/;
const UNIX = /^unix:\/\/(\/[^\0]+)$/;

/** There is no tcp:// on purpose, because a Docker port without TLS gives root on the host to everyone who can reach it. */
export function parseHostAddress(text: string): HostAddress | null {
  if (text === 'npipe:////./pipe/docker_engine' && process.platform === 'win32') return { kind: 'unix', path: String.raw`\\.\pipe\docker_engine` };
  const path = UNIX.exec(text)?.[1];
  if (path !== undefined) return { kind: 'unix', path };
  const [, target, port = null] = SSH.exec(text) ?? [];
  return target === undefined ? null : { kind: 'ssh', target, port };
}
