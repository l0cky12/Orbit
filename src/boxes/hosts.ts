import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateJson } from '../config.js';
import { errorMessage } from '../logger.js';
import { parseHostAddress } from './address.js';
import { DockerHost } from './docker-host.js';
import { DockerHostProvider } from './docker-provider.js';
import type { BoxProvider } from './provider.js';
import { BoxError, BoxHost, type Box, type BoxProblem, type HostHealth } from './types.js';

const HostsFile = z.strictObject({ hosts: z.array(BoxHost) });

export type HostView = BoxHost & {
  status: ({ state: 'ready' } & HostHealth) | { state: 'error'; kind: BoxProblem; message: string };
  boxes: Box[];
};

type Attached = BoxHost & { provider: BoxProvider };

/** The Docker hosts that the user attached. The file holds addresses only, because ssh keeps the keys. */
export class BoxHosts {
  readonly #home: string;
  #attached: readonly Attached[];

  constructor(home: string) {
    this.#home = home;
    this.#attached = this.#read().map((host) => ({ ...host, provider: this.#connect(host) }));
  }

  overview(): Promise<HostView[]> {
    return Promise.all(this.#attached.map(viewOf));
  }

  async attach(host: BoxHost): Promise<HostView> {
    const refuseTaken = () => {
      if (this.#attached.some(({ name }) => name === host.name)) throw new BoxError('exists', `there is already a host named ${host.name}`);
    };
    refuseTaken();
    const attached = { ...host, provider: this.#connect(host) };
    await attached.provider.health();
    refuseTaken();
    this.#save([...this.#attached, attached]);
    return viewOf(attached);
  }

  detach(name: string): boolean {
    const gone = this.#attached.find((host) => host.name === name);
    if (!gone) return false;
    this.#save(this.#attached.filter((host) => host !== gone));
    gone.provider.close();
    return true;
  }

  provider(name: string): BoxProvider {
    const host = this.#attached.find((attached) => attached.name === name);
    if (!host) throw new BoxError('missing', `there is no host named ${name}`);
    return host.provider;
  }

  close(): void {
    for (const { provider } of this.#attached) provider.close();
  }

  #connect({ address }: BoxHost): BoxProvider {
    const parsed = parseHostAddress(address);
    if (!parsed) throw new Error(`${address} is not the address of a Docker host`);
    return new DockerHostProvider(new DockerHost(parsed, this.#home));
  }

  get #path(): string {
    return join(this.#home, 'box-hosts.json');
  }

  #read(): BoxHost[] {
    if (!existsSync(this.#path)) return [];
    try {
      return HostsFile.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).hosts;
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again: ${errorMessage(error)}`);
    }
  }

  #save(next: readonly Attached[]): void {
    writePrivateJson(this.#path, { hosts: next.map(({ name, address }) => ({ name, address })) });
    this.#attached = next;
  }
}

async function viewOf({ name, address, provider }: Attached): Promise<HostView> {
  try {
    const [health, boxes] = await Promise.all([provider.health(), provider.listBoxes()]);
    return { name, address, status: { state: 'ready', ...health }, boxes };
  } catch (error) {
    if (!(error instanceof BoxError)) throw error;
    return { name, address, status: { state: 'error', kind: error.kind, message: error.message }, boxes: [] };
  }
}
