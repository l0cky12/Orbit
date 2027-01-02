import { z } from 'zod';
import type { Keychain, KeychainKind } from '../keychain.js';
import { MIN_SECRET_LENGTH, type Secrets } from '../secrets.js';

const PREFIX = 'site-login:';

/** `example.com` and `www.example.com` are two sites, each with its own login. */
export const LoginSite = z
  .string()
  .max(300)
  .transform((text, context) => {
    const url = URL.parse(text.includes('://') ? text : `https://${text}`);
    if (url?.protocol === 'https:' && url.username === '' && url.password === '' && /^[\w.-]+(:\d+)?$/.test(url.host)) return url.host;
    context.addIssue({ code: 'custom', message: 'must be the address of an https site, such as www.example.com' });
    return z.NEVER;
  });
export const SaveLogin = z.strictObject({
  username: z.string().min(1).max(500),
  password: z.string().min(MIN_SECRET_LENGTH, `must have at least ${MIN_SECRET_LENGTH} characters, because agentd cannot hide a shorter one from the Bots`).max(1_000),
});
export type SiteLogin = z.infer<typeof SaveLogin>;
export type LoginOverview = { store: KeychainKind; logins: { site: string; username: string }[] };

export class SiteLogins {
  readonly #open: () => Promise<Keychain>;
  readonly #secrets: Secrets;
  readonly #requireUnlocked: () => void;

  constructor(open: () => Promise<Keychain>, secrets: Secrets, requireUnlocked: () => void) {
    this.#requireUnlocked = requireUnlocked;
    this.#open = open;
    this.#secrets = secrets;
  }

  async #keychain(): Promise<Keychain> {
    this.#requireUnlocked();
    const store = await this.#open();
    this.#requireUnlocked();
    return store;
  }

  async list(): Promise<LoginOverview> {
    const keychain = await this.#keychain();
    const names = (await keychain.list()).filter((name) => name.startsWith(PREFIX));
    const logins = await Promise.all(
      names.map(async (name) => {
        const site = name.slice(PREFIX.length);
        const login = await this.find(site);
        return login ? [{ site, username: login.username }] : [];
      }),
    );
    this.#requireUnlocked();
    return { store: keychain.kind, logins: logins.flat() };
  }

  async find(site: string): Promise<SiteLogin | null> {
    const name = PREFIX + site;
    const saved = await (await this.#keychain()).get(name);
    this.#requireUnlocked();
    if (saved === null) return null;
    const login = readLogin(saved);
    if (!login) throw new Error(`the login for ${site} cannot be read. Save it again in Settings.`);
    this.#secrets.hideRotating(name, [login.password]);
    return login;
  }

  async save(site: string, login: SiteLogin): Promise<void> {
    const name = PREFIX + site;
    this.#secrets.hideRotating(name, [login.password]);
    await (await this.#keychain()).set(name, JSON.stringify(login));
  }

  async remove(site: string): Promise<boolean> {
    const name = PREFIX + site;
    const keychain = await this.#keychain();
    if ((await keychain.get(name)) === null) return false;
    this.#requireUnlocked();
    await keychain.delete(name);
    return true;
  }
}

/** An error of the JSON parser quotes the text, which holds the password. */
function readLogin(saved: string): SiteLogin | null {
  try {
    return SaveLogin.parse(JSON.parse(saved));
  } catch {
    return null;
  }
}
