import { connect } from 'node:net';
import { pipeline } from 'node:stream';

const args = process.argv.slice(2);
const target = args[args.indexOf('--') + 1];
const failures = {
  'unknown-host': ['Host key verification failed.', 255],
  'no-key': ['skydocked@no-key: Permission denied (publickey).', 255],
  'no-group': ['permission denied while trying to connect to the docker API at unix:///var/run/docker.sock', 1],
  'no-docker': ['bash: line 1: docker: command not found', 127],
  offline: ['ssh: connect to host offline port 22: No route to host', 255],
};
const [message, code] = failures[target.split('@').at(-1)] ?? [];
if (message) {
  console.error(message);
  process.exit(code);
}
if (args.at(args.indexOf('--') + 2) === 'test') {
  console.log(process.env.STUB_SAYS ?? '');
  process.exit(0);
}
const far = args.includes('-W') ? connect(Number(process.env.STUB_FAR_PORT), '127.0.0.1') : connect(process.env.STUB_DOCKER_SOCKET);
pipeline(process.stdin, far, process.stdout, () => process.exit(0));
