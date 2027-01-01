import { connect } from 'node:net';

/* ssh runs this as its ProxyCommand, and the daemon at the socket opens the connection. */
const [socket = '', host, port, vm] = process.argv.slice(2);
const near = connect(socket, () => near.write(`${JSON.stringify({ host, port, ...(vm !== undefined && { vm }) })}\n`, () => process.stdin.pipe(near)));
near.on('error', () => process.exit(1)).on('close', () => process.exit(0)).pipe(process.stdout);
