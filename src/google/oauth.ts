import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { guarded, withTimeLimit } from '../mcp/fetch.js';

export const GOOGLE_URLS = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  gmail: 'https://gmail.googleapis.com/gmail/v1',
  calendar: 'https://www.googleapis.com/calendar/v3',
  sheets: 'https://sheets.googleapis.com/v4',
  docs: 'https://docs.googleapis.com/v1',
  drive: 'https://www.googleapis.com/drive/v3',
  tasks: 'https://tasks.googleapis.com/tasks/v1',
  slides: 'https://slides.googleapis.com/v1',
  people: 'https://people.googleapis.com/v1',
};
export type GoogleUrls = typeof GOOGLE_URLS;

export const CLIENT_ID_NAME = 'GOOGLE_OAUTH_CLIENT_ID';
export const CLIENT_SECRET_NAME = 'GOOGLE_OAUTH_CLIENT_SECRET';
export type OAuthClient = { id: string; secret: string; packaged?: true };

const packagedClient = new URL('./desktop-client.json', import.meta.url);
const DesktopClient = z.strictObject({ id: z.string().min(1), secret: z.string().min(8) });

export function findClient(stored: Record<string, string>, file = packagedClient): OAuthClient | null {
  const find = (name: string) => (process.env[name] ?? stored[name])?.trim();
  const id = find(CLIENT_ID_NAME);
  const secret = find(CLIENT_SECRET_NAME);
  if (id && secret) return { id, secret };
  if (!existsSync(file)) return null;
  const client = DesktopClient.parse(JSON.parse(readFileSync(file, 'utf8')));
  return { ...client, packaged: true };
}

const REQUEST_TIMEOUT_MS = 15_000;
const IDENTITY_SCOPES = ['openid', 'email'];

const ENDED = {
  invalid_grant: 'Google ended this sign-in.',
  admin_policy_enforced: 'The administrator of this Google account blocks this access.',
  missing: 'The keychain of this computer does not return this sign-in.',
};
export const GoogleRefusal = z.enum(['invalid_grant', 'admin_policy_enforced']);
export const EndedReason = z.enum([...GoogleRefusal.options, 'missing']);
export type EndedReason = z.infer<typeof EndedReason>;
export const describeEnd = (reason: EndedReason) => ENDED[reason];

export class GrantEnded extends Error {
  readonly reason: EndedReason;
  constructor(reason: EndedReason) {
    super(describeEnd(reason));
    this.reason = reason;
  }
}

const TokenReply = z
  .object({ access_token: z.string().min(1), expires_in: z.number().positive(), refresh_token: z.string().min(1).optional(), scope: z.string().default(''), id_token: z.string().optional() })
  .transform((reply) => ({
    accessToken: reply.access_token,
    expiresAt: Date.now() + reply.expires_in * 1_000,
    refreshToken: reply.refresh_token,
    scopes: reply.scope.split(' ').filter(Boolean),
    idToken: reply.id_token,
  }));
export type Tokens = z.infer<typeof TokenReply>;

export const AccountId = z.string().regex(/^\w{1,255}$/);
const Identity = z.object({ sub: AccountId, email: z.email(), aud: z.string() });
export type SignIn = Tokens & { id: string; email: string };

const Refusal = z.object({ error: z.string().regex(/^[a-z_]{1,60}$/), error_description: z.string().optional() });

export type AuthorizeRequest = { redirectUrl: string; scopes: string[]; state: string; verifier: string; consent: boolean; loginHint: string | null };

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const randomText = () => randomBytes(32).toString('base64url');

export class GoogleOAuth {
  readonly #client: OAuthClient;
  readonly #urls: GoogleUrls;
  readonly #closing: AbortSignal;

  constructor(client: OAuthClient, urls: GoogleUrls, closing: AbortSignal) {
    this.#client = client;
    this.#urls = urls;
    this.#closing = closing;
  }

  get packagedId(): string | null {
    return this.#client.packaged ? this.#client.id : null;
  }

  authorizeUrl({ redirectUrl, scopes, state, verifier, consent, loginHint }: AuthorizeRequest): string {
    const prompt = [...(loginHint === null ? ['select_account'] : []), ...(consent ? ['consent'] : [])].join(' ');
    const query = new URLSearchParams({
      client_id: this.#client.id,
      redirect_uri: redirectUrl,
      response_type: 'code',
      scope: [...IDENTITY_SCOPES, ...scopes].join(' '),
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      include_granted_scopes: 'true',
      ...(loginHint !== null && { login_hint: loginHint }),
      ...(prompt && { prompt }),
    });
    return `${this.#urls.authorize}?${query}`;
  }

  async exchange(code: string, verifier: string, redirectUrl: string): Promise<SignIn> {
    const tokens = await this.#ask({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUrl });
    const { sub, email } = this.#identityIn(tokens.idToken);
    return { ...tokens, id: sub, email };
  }

  refresh(refreshToken: string): Promise<Tokens> {
    return this.#ask({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async revoke(token: string): Promise<void> {
    const response = await this.#post(this.#urls.revoke, { token });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Google answered ${response.status}`);
  }

  // Google allows skipping the signature check for an ID token that comes straight from its token endpoint over TLS.
  #identityIn(idToken = ''): z.infer<typeof Identity> {
    const payload = Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString();
    const identity = Identity.safeParse(parseJson(payload));
    if (!identity.success || identity.data.aud !== this.#client.id) throw new Error('Google did not say which account signed in');
    return identity.data;
  }

  async #ask(form: Record<string, string>): Promise<Tokens> {
    const response = await this.#post(this.#urls.token, { client_id: this.#client.id, client_secret: this.#client.secret, ...form });
    const answer: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const reply = TokenReply.safeParse(answer);
      if (!reply.success) throw new Error('Google answered in a form that Skydocked does not know');
      return reply.data;
    }
    const refusal = Refusal.safeParse(answer).data;
    const code = refusal?.error;
    const ended = GoogleRefusal.safeParse(code);
    if (ended.success) throw new GrantEnded(ended.data);
    const rejectedClient = code === 'invalid_client' || (code === 'invalid_request' && refusal?.error_description?.includes('client_secret'));
    if (this.packagedId && rejectedClient) throw new Error('Google rejected sign-in for this build of Skydocked. Check for an update.');
    if (code === 'invalid_client') throw new Error(`Google does not accept the OAuth client; check ${CLIENT_ID_NAME} and ${CLIENT_SECRET_NAME}`);
    throw new Error(`Google answered ${response.status}${code ? ` ${code}` : ''}`);
  }

  async #post(url: string, form: Record<string, string>): Promise<Response> {
    const init = { method: 'POST', body: new URLSearchParams(form), redirect: 'error', signal: this.#closing } as const;
    return guarded(await fetch(url, withTimeLimit(init, REQUEST_TIMEOUT_MS)));
  }
}
