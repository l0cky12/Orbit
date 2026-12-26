import { once } from 'node:events';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { pipeline, type Duplex } from 'node:stream';
import { BoxError } from './types.js';

/** A port on this computer that leads to a port that only the Docker host can reach. */
export class Tunnel {
  readonly #server: Server;
  readonly #clients = new Set<Socket>();

  constructor(dial: () => Duplex) {
    this.#server = createServer((client) => {
      this.#clients.add(client);
      client.on('close', () => this.#clients.delete(client));
      const far = dial();
      pipeline(client, far, client, () => far.destroy());
    });
  }

  async open(): Promise<number> {
    if (!this.#server.listening) {
      this.#server.listen(0, '127.0.0.1');
      const closed = once(this.#server, 'close').then(() => Promise.reject(new BoxError('missing', 'this box was stopped or its host was detached')));
      await Promise.race([once(this.#server, 'listening'), closed]);
    }
    return (this.#server.address() as AddressInfo).port;
  }

  close(): void {
    this.#server.close();
    for (const client of this.#clients) client.destroy();
  }
}
