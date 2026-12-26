import { DockerEngine } from './docker-engine.js';

/** `scripts/verify/boxes-flow.mjs` runs this as its own process and reads the address from the first line. */
const engine = await DockerEngine.start();
engine.labels = ['orbit.publish=100.101.102.103'];
process.on('SIGTERM', () => void engine.close().then(() => process.exit(0)));
console.log(engine.address);
