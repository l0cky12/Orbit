/* A VM signs nothing itself. Skydocked signs this once with the host key of the VM, before it deletes its own copy of that key. */
export const PROOF_NAMESPACE = 'skydocked-vm';
export const statementOf = ({ host, port }: { host: string; port: number }) => `Skydocked made this machine on ${host}:${port}.\n`;
