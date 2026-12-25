import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Keychain } from '../keychain.js';
import type { Secrets } from '../secrets.js';
import type { Send } from './byo-api.js';
import { assertPullable } from './byo-image.js';
import { ByoError, CLOUDS, type BoxTokens, type ByoBox, type ByoBoxProvider, type ByoBoxSpec, type Cloud, type CloudId } from './byo-types.js';
import { FlyProvider, readFlyToken } from './fly-provider.js';
import { HetznerProvider } from './hetzner-provider.js';

export const CloudToken = z
  .string()
  .transform(readFlyToken)
  .pipe(z.string().min(20, 'is too short for an API token').max(8_000, 'is too long for an API token').regex(/^[\x21-\x7e]*$/, 'must be one line without spaces'));

const PROVIDERS = { fly: FlyProvider, hetzner: HetznerProvider };

type CloudStatus =
  | { state: 'no_token' }
  | { state: 'ready'; boxes: ByoBox[] }
  /** The token is stored, but the cloud did not list the boxes. */
  | { state: 'error'; message: string }
  /** Nobody can tell whether there is a token. */
  | { state: 'keychain_error'; message: string };
export type CloudView = Cloud & { status: CloudStatus };

type Options = { image: string; secrets: Secrets; openKeychain: () => Promise<Keychain>; send?: Send };

/** The boxes in the cloud accounts of the user. The tokens are in the keychain only, and each one is redacted before its first use. */
export class ByoBoxes {
  readonly #image: string;
  readonly #secrets: Secrets;
  readonly #openKeychain: () => Promise<Keychain>;
  readonly #send: Send;
  readonly #known = new Map<string, string | null>();
  readonly #busy = new Set<CloudId>();
  #keychain: Promise<Keychain> | null = null;

  constructor({ image, secrets, openKeychain, send = fetch }: Options) {
    this.#image = image;
    this.#secrets = secrets;
    this.#openKeychain = openKeychain;
    this.#send = send;
  }

  overview(): Promise<CloudView[]> {
    return Promise.all(Object.values(CLOUDS).map((cloud) => this.#view(cloud)));
  }

  /** Saves the token only after the cloud accepted it. */
  async saveToken(cloud: CloudId, token: string): Promise<CloudView> {
    await this.#connect(cloud, token).checkToken();
    await this.#save(tokenEntry(cloud), token);
    return this.#view(CLOUDS[cloud]);
  }

  /** The boxes keep running, and keep costing money. */
  async removeToken(cloud: CloudId): Promise<CloudView> {
    await this.#remove(tokenEntry(cloud));
    return this.#view(CLOUDS[cloud]);
  }

  async create(id: CloudId, spec: ByoBoxSpec): Promise<ByoBox> {
    const cloud = CLOUDS[id];
    if (!cloud.regions.some((region) => region.id === spec.region)) throw new ByoError('invalid', `${cloud.label} has no region ${spec.region} in Orbit`);
    if (!cloud.sizes.some((size) => size.id === spec.size)) throw new ByoError('invalid', `${cloud.label} has no size ${spec.size} in Orbit`);
    if (cloud.needsTailscaleKey !== (spec.tailscaleKey !== undefined)) {
      throw new ByoError('invalid', `a box on ${cloud.label} ${cloud.needsTailscaleKey ? 'needs a' : 'does not use a'} Tailscale auth key`);
    }
    return this.#exclusive(id, async () => {
      if (spec.tailscaleKey !== undefined) this.#secrets.hide({ TAILSCALE_AUTH_KEY: spec.tailscaleKey });
      const provider = await this.provider(id);
      await assertPullable(this.#image, this.#send);
      return provider.createBox(spec);
    });
  }

  async destroy(id: CloudId, name: string): Promise<void> {
    await this.#exclusive(id, async () => (await this.provider(id)).destroyBox(name));
  }

  async provider(cloud: CloudId): Promise<ByoBoxProvider> {
    const token = await this.#read(tokenEntry(cloud));
    if (token === null) throw new ByoError('token_refused', `Orbit has no API token for ${CLOUDS[cloud].label}`);
    return this.#connect(cloud, token);
  }

  /** A box that is destroyed while it is created would keep running without its key. */
  async #exclusive<T>(id: CloudId, run: () => Promise<T>): Promise<T> {
    if (this.#busy.has(id)) throw new ByoError('busy', `Orbit is still creating or destroying a box on ${CLOUDS[id].label}. Try again when it is done.`);
    this.#busy.add(id);
    try {
      return await run();
    } finally {
      this.#busy.delete(id);
    }
  }

  async #view(cloud: Cloud): Promise<CloudView> {
    return { ...cloud, status: await this.#status(cloud.id) };
  }

  async #status(cloud: CloudId): Promise<CloudStatus> {
    let token: string | null;
    try {
      token = await this.#read(tokenEntry(cloud));
    } catch (error) {
      return { state: 'keychain_error', message: reasonOf(error) };
    }
    if (token === null) return { state: 'no_token' };
    try {
      return { state: 'ready', boxes: await this.#connect(cloud, token).listBoxes() };
    } catch (error) {
      return { state: 'error', message: reasonOf(error) };
    }
  }

  #connect(cloud: CloudId, token: string): ByoBoxProvider {
    this.#hide(cloud, token);
    return new PROVIDERS[cloud]({ token, image: this.#image, tokens: this.#boxTokens(cloud), redact: this.#secrets.redact, send: this.#send });
  }

  #boxTokens(cloud: CloudId): BoxTokens {
    const entry = (box: string) => `byo-box:${cloud}:${box}`;
    const hide = (token: string) => this.#secrets.hide({ ORBIT_BOX_TOKEN: token });
    return {
      create: async (box) => {
        const token = randomBytes(32).toString('hex');
        hide(token);
        await this.#save(entry(box), token);
        return token;
      },
      get: async (box) => {
        const token = await this.#read(entry(box));
        if (token === null) throw new ByoError('missing', `this computer does not have the key of ${box}. Connect from the computer that created it.`);
        hide(token);
        return token;
      },
      forget: (box) => this.#remove(entry(box)),
    };
  }

  /** A Fly.io token can be a list of tokens, and each part works on its own. */
  #hide(cloud: CloudId, token: string): void {
    for (const part of [token, ...token.split(',').filter((each) => each.length >= 20)]) this.#secrets.hide({ [`${cloud.toUpperCase()}_API_TOKEN`]: part });
  }

  async #read(entry: string): Promise<string | null> {
    const known = this.#known.get(entry);
    if (known !== undefined) return known;
    const value = await this.#use((keychain) => keychain.get(entry));
    this.#known.set(entry, value);
    return value;
  }

  async #save(entry: string, value: string): Promise<void> {
    await this.#use((keychain) => keychain.set(entry, value));
    this.#known.set(entry, value);
  }

  async #remove(entry: string): Promise<void> {
    await this.#use((keychain) => keychain.delete(entry));
    this.#known.set(entry, null);
  }

  /** The keychain opens at the first use, because opening it can ask the user to unlock it. */
  async #use<T>(run: (keychain: Keychain) => Promise<T>): Promise<T> {
    try {
      this.#keychain ??= this.#openKeychain();
      return await run(await this.#keychain);
    } catch (error) {
      this.#keychain = null;
      throw new ByoError('failed', `cannot use the keychain: ${this.#secrets.redact(error instanceof Error ? error.message : String(error))}`);
    }
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof ByoError) return error.message;
  throw error;
}

/* The colon keeps these names out of {{secret:NAME}}, so no tool call of a Bot can ask for one. */
const tokenEntry = (cloud: CloudId) => `byo-token:${cloud}`;
