import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initializeTrustedCAs, setTrustedCAs } from '../src/trusted-ca.js';

/** Makes a certificate for 127.0.0.1 and lets this process trust the authority that signed it. */
export function trustedCertificate(folder: string): { tls: { key: string; cert: string }; ca: string } {
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: folder, stdio: 'ignore' });
  openssl('req', '-new', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '2', '-subj', '/CN=VM Test CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign', '-keyout', 'ca.key', '-out', 'ca.pem');
  openssl('req', '-new', '-newkey', 'rsa:2048', '-noenc', '-subj', '/CN=vm', '-keyout', 'vm.key', '-out', 'vm.csr');
  writeFileSync(join(folder, 'vm.ext'), 'subjectAltName=IP:127.0.0.1\nauthorityKeyIdentifier=keyid\nsubjectKeyIdentifier=hash\n');
  openssl('x509', '-req', '-in', 'vm.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'vm.ext', '-out', 'vm.pem');
  const read = (name: string) => readFileSync(join(folder, name), 'utf8');
  const ca = read('ca.pem');
  initializeTrustedCAs(folder, () => {});
  setTrustedCAs(folder, [ca]);
  return { tls: { key: read('vm.key'), cert: read('vm.pem') }, ca };
}
