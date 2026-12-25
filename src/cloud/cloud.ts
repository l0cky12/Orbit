import { z } from 'zod';
import type { Keychain } from '../keychain.js';
import type { Secrets } from '../secrets.js';

const TOKEN_NAME = 'ORBIT_CLOUD_TOKEN';
const ANSWER_WITHIN_MS = 30_000;

/** Orbit Cloud is updated on its own, so names that this Orbit does not know must not break the page. */
const Name = z.string().max(32);
const PlanId = z.string().regex(/^[a-z0-9_-]{1,32}$/);
const BoxId = z.string().regex(/^[a-z0-9]{1,64}$/);
const Email = z.string().trim().min(1).max(254);
const Password = z.string().min(1).max(200);

export const CloudAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('sign_up'), email: Email, password: Password }),
  z.strictObject({ kind: z.literal('sign_in'), email: Email, password: Password }),
  z.strictObject({ kind: z.literal('sign_out') }),
  z.strictObject({ kind: z.literal('choose_plan'), plan: PlanId }),
  z.strictObject({ kind: z.literal('manage_billing') }),
  z.strictObject({ kind: z.literal('create_box'), name: z.string().trim().min(1).max(60) }),
  z.strictObject({ kind: z.literal('open_box'), id: BoxId }),
  z.strictObject({ kind: z.literal('restart_box'), id: BoxId }),
  z.strictObject({ kind: z.literal('delete_box'), id: BoxId }),
]);
export type CloudAction = z.infer<typeof CloudAction>;

const Account = z.object({
  email: z.string(),
  plan: PlanId.nullable(),
  standing: Name,
  quota: z.number().int().nonnegative(),
  endsAt: z.string().nullable(),
  plans: z.array(z.object({ id: PlanId, name: z.string(), boxes: z.number().int().positive() })),
  boxes: z.array(
    z.object({ id: BoxId, name: z.string(), status: Name, createdAt: z.string() }),
  ),
});

const isLocal = (hostname: string) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
const Page = z.url().refine((text) => {
  const { protocol, hostname, username, password } = new URL(text);
  return (protocol === 'https:' || (protocol === 'http:' && isLocal(hostname))) && username === '' && password === '';
}, 'is not a page that Orbit may open');

const SessionAnswer = z.object({ token: z.string().regex(/^ocs_[\w-]{20,200}$/), account: Account });
const PageAnswer = z.object({ url: Page });
const ConnectAnswer = z.object({ url: Page, token: z.string().regex(/^[\w-]+\.[\w-]+\.[\w-]+$/) });
const Refusal = z.object({ message: z.string().max(500) });

export type CloudView = { state: 'not_configured' } | { state: 'signed_out' } | { state: 'signed_in'; account: z.infer<typeof Account> };
export type CloudAnswer = { view: CloudView; open: string | null };

export class CloudProblem extends Error {
  readonly kind: 'refused' | 'unreachable';

  constructor(kind: CloudProblem['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

class SignedOut extends Error {}

function connectPage({ url, token }: z.infer<typeof ConnectAnswer>): string {
  const page = new URL('/connect', url);
  // A browser keeps the fragment to itself, so the token stays out of the logs of servers.
  page.hash = `token=${token}`;
  return page.href;
}

type CloudOptions = { url: string | undefined; secrets: Secrets; openKeychain: () => Promise<Keychain> };

export class OrbitCloud {
  readonly #url: string | undefined;
  readonly #secrets: Secrets;
  readonly #openKeychain: () => Promise<Keychain>;
  #keychain: Promise<Keychain> | undefined;

  constructor({ url, secrets, openKeychain }: CloudOptions) {
    this.#url = url;
    this.#secrets = secrets;
    this.#openKeychain = openKeychain;
  }

  async view(): Promise<CloudView> {
    if (this.#url === undefined) return { state: 'not_configured' };
    const token = await this.#token();
    if (token === null) return { state: 'signed_out' };
    try {
      return { state: 'signed_in', account: await this.#call(Account, 'GET', '/v1/account', token) };
    } catch (error) {
      if (!(error instanceof SignedOut)) throw error;
      await this.#forget(token);
      return { state: 'signed_out' };
    }
  }

  async act(action: CloudAction): Promise<CloudAnswer> {
    if (this.#url === undefined) throw new CloudProblem('refused', 'Orbit Cloud has no address: set cloudUrl in config.json and restart the daemon');
    if (action.kind === 'sign_in' || action.kind === 'sign_up') {
      const { email, password } = action;
      const { token, account } = await this.#call(SessionAnswer, 'POST', action.kind === 'sign_in' ? '/v1/sessions' : '/v1/accounts', null, { email, password });
      await this.#keep(token);
      return { view: { state: 'signed_in', account }, open: null };
    }
    const token = await this.#token();
    if (token === null) return { view: { state: 'signed_out' }, open: null };
    try {
      return await this.#perform(action, token);
    } catch (error) {
      if (!(error instanceof SignedOut)) throw error;
      await this.#forget(token);
      return { view: { state: 'signed_out' }, open: null };
    }
  }

  async #perform(action: Exclude<CloudAction, { kind: 'sign_in' | 'sign_up' }>, token: string): Promise<CloudAnswer> {
    const changeBoxes = async (method: string, path: string, body?: unknown): Promise<CloudAnswer> => ({
      view: { state: 'signed_in', account: await this.#call(Account, method, path, token, body) },
      open: null,
    });
    // The account is read first. After the action, a failed read would hide a page that is already waiting for the user.
    const openPage = async <T extends z.ZodType>(answer: T, path: string, pageOf: (answer: z.infer<T>) => string, body: unknown = {}): Promise<CloudAnswer> => {
      const account = await this.#call(Account, 'GET', '/v1/account', token);
      return { view: { state: 'signed_in', account }, open: pageOf(await this.#call(answer, 'POST', path, token, body)) };
    };
    switch (action.kind) {
      case 'sign_out':
        await this.#forget(token);
        await this.#call(z.unknown(), 'DELETE', '/v1/sessions/current', token).catch(() => {});
        return { view: { state: 'signed_out' }, open: null };
      case 'choose_plan':
        return openPage(PageAnswer, '/v1/billing/checkout', ({ url }) => url, { plan: action.plan });
      case 'manage_billing':
        return openPage(PageAnswer, '/v1/billing/portal', ({ url }) => url);
      case 'open_box':
        return openPage(ConnectAnswer, `/v1/boxes/${action.id}/connect`, connectPage);
      case 'create_box':
        return changeBoxes('POST', '/v1/boxes', { name: action.name });
      case 'restart_box':
        return changeBoxes('POST', `/v1/boxes/${action.id}/restart`, {});
      case 'delete_box':
        return changeBoxes('DELETE', `/v1/boxes/${action.id}`);
    }
  }

  async #call<T extends z.ZodType>(answer: T, method: string, path: string, token: string | null, body?: unknown): Promise<z.infer<T>> {
    let response: Response;
    let content: unknown;
    try {
      response = await fetch(`${this.#url}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
        headers: { ...(token !== null && { authorization: `Bearer ${token}` }), ...(body !== undefined && { 'content-type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      content = await response.json();
    } catch {
      throw new CloudProblem('unreachable', 'Orbit Cloud did not answer. Check the connection, then try again.');
    }
    if (response.status === 401 && token !== null) throw new SignedOut();
    if (!response.ok) {
      const refusal = Refusal.safeParse(content);
      throw new CloudProblem(response.status < 500 ? 'refused' : 'unreachable', refusal.data?.message ?? `Orbit Cloud answered with HTTP ${response.status}.`);
    }
    const parsed = answer.safeParse(content);
    if (!parsed.success) throw new CloudProblem('unreachable', 'Orbit Cloud gave an answer that this Orbit cannot read. Update Orbit.');
    return parsed.data;
  }

  /** Opened on first use, because a locked keyring asks the user for a password. */
  #open(): Promise<Keychain> {
    this.#keychain ??= this.#openKeychain().catch((error: unknown) => {
      this.#keychain = undefined;
      throw error;
    });
    return this.#keychain;
  }

  async #token(): Promise<string | null> {
    const token = await (await this.#open()).get(TOKEN_NAME);
    if (token !== null) this.#secrets.hide({ [TOKEN_NAME]: token });
    return token;
  }

  async #keep(token: string): Promise<void> {
    this.#secrets.hide({ [TOKEN_NAME]: token });
    await (await this.#open()).set(TOKEN_NAME, token);
  }

  async #forget(token: string): Promise<void> {
    const keychain = await this.#open();
    if ((await keychain.get(TOKEN_NAME)) === token) await keychain.delete(TOKEN_NAME);
  }
}
