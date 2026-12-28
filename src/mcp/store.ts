import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import { z } from 'zod';
import { CONNECTORS_KEY, readSecretsFile, writeSecretsFile } from '../config.js';
import { MIN_SECRET_LENGTH } from '../secrets.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const MAX_SECRET_LENGTH = 8_000;

export const isLoopback = (address: string | URL) => LOOPBACK.has(new URL(address).hostname);
export const isPrivateUrl = (address: string | URL) => new URL(address).protocol === 'https:' || (new URL(address).protocol === 'http:' && isLoopback(address));

export const ConnectorName = z.string().regex(/^[A-Za-z0-9-]{1,40}$/, 'must be 1 to 40 letters, digits or hyphens');
export const SecretText = z.string().regex(/^[\x21-\x7e]+$/, 'must be one line without spaces').min(MIN_SECRET_LENGTH).max(MAX_SECRET_LENGTH);
const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable');
const HeaderName = z.string().regex(/^[A-Za-z0-9-]{1,100}$/, 'must be the name of a header');

const StdioServer = z.strictObject({
  type: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(EnvName, z.string()).default({}),
  secretEnv: z.record(EnvName, z.string().min(MIN_SECRET_LENGTH).max(MAX_SECRET_LENGTH)).default({}),
});
export type StdioServer = z.infer<typeof StdioServer>;

const NoAuth = z.strictObject({ type: z.literal('none') });
const GhAuth = z.strictObject({ type: z.literal('cli'), program: z.literal('gh') });
const TokenAuth = z.strictObject({ type: z.literal('token'), header: HeaderName.default('Authorization'), token: SecretText });

const Client = z.looseObject({ client_id: z.string(), client_secret: z.string().optional() });
const Tokens = z.looseObject({ access_token: z.string(), token_type: z.string(), expires_in: z.number().optional(), refresh_token: z.string().optional() });
const Discovery = z.custom<OAuthDiscoveryState>((value) => z.looseObject({ authorizationServerUrl: z.string() }).safeParse(value).success);
const GitHub = z.object({
  broker: z.string(),
  slug: z.string(),
  installations: z.array(z.object({ id: z.int().positive(), owner: z.string(), organization: z.boolean(), selection: z.enum(['all', 'selected']) })),
});
export type GitHubGrant = z.infer<typeof GitHub>;
const OAuth = z.strictObject({
  type: z.literal('oauth'),
  scope: z.string().optional(),
  authorizeParams: z.record(z.string(), z.string()).default({}),
  ownClient: z.boolean(),
  client: Client.optional(),
  tokens: Tokens.optional(),
  account: z.string().optional(),
  github: GitHub.optional(),
  expiresAt: z.number().optional(),
  discovery: Discovery.optional(),
});
export type OAuth = z.infer<typeof OAuth>;
export type Grant = Pick<OAuth, 'github' | 'account' | 'client' | 'tokens' | 'expiresAt' | 'discovery'>;
export type TokenAuth = z.infer<typeof TokenAuth>;

const ServerUrl = z.url({ protocol: /^https?$/ }).refine((text) => {
  const { username, password } = new URL(text);
  return username === '' && password === '' && !/[?#]/.test(text);
}, 'must not contain credentials, a query or a fragment');
const HttpServer = z
  .strictObject({ type: z.literal('http'), url: ServerUrl, auth: z.discriminatedUnion('type', [NoAuth, TokenAuth, GhAuth, OAuth]) })
  .refine(({ url, auth }) => auth.type === 'none' || isPrivateUrl(url), 'a server that needs a sign-in must use https');
export type HttpServer = z.infer<typeof HttpServer>;

const ServiceServer = z
  .strictObject({
    type: z.literal('service'),
    service: z.literal('vercel'),
    url: ServerUrl,
    auth: z.discriminatedUnion('type', [z.strictObject({ type: z.literal('token'), token: SecretText }), z.strictObject({ type: z.literal('cli') })]),
  })
  .refine(({ url }) => isPrivateUrl(url), 'a service must use https');
export type ServiceServer = z.infer<typeof ServiceServer>;

export const TailnetId = z.string().regex(/^[0-9a-f]{16}$/, 'must be the ID of a Tailscale account');
const TailnetAccount = z.strictObject({ id: TailnetId, login: z.string(), tailnet: z.string() });
export type TailnetAccount = z.infer<typeof TailnetAccount>;

/** Each account is a device that Skydocked runs, and the key of the device lives in a folder of its own. The first account is the default. */
const TailnetServer = z.strictObject({ type: z.literal('tailnet'), accounts: z.array(TailnetAccount) });
export type TailnetServer = z.infer<typeof TailnetServer>;
export const TAILNET_CONNECTOR = 'tailscale';

const Server = z.union([StdioServer, HttpServer, ServiceServer, TailnetServer]);
export type ConnectorServer = z.infer<typeof Server>;

const Connector = z.strictObject({
  preset: z.string().optional(),
  enabled: z.boolean(),
  safeTools: z.array(z.string()),
  server: Server,
});
export type Connector = z.infer<typeof Connector>;

/** Before Skydocked had a device of its own, Tailscale used an API key or the program on this computer. Such a connector stays, but it asks for a sign-in and forgets its key. */
const EarlierTailscale = z
  .object({ preset: z.string().optional(), enabled: z.boolean(), server: z.object({ type: z.literal('service'), service: z.literal('tailscale') }) })
  .transform(({ preset, enabled }): Connector => ({ ...(preset !== undefined && { preset }), enabled, safeTools: [], server: { type: 'tailnet', accounts: [] } }));
const Stored = z.record(ConnectorName, z.union([EarlierTailscale, Connector]));

const OAuthInput = z
  .strictObject({ type: z.literal('oauth'), clientId: z.string().min(1).max(500).optional(), clientSecret: SecretText.optional(), scope: z.string().max(4_000).optional() })
  .refine(({ clientId, clientSecret }) => clientSecret === undefined || clientId !== undefined, 'a client secret needs a client ID')
  .transform(({ clientId, clientSecret, scope }) => oauth({ clientId, clientSecret, scope }));

export const ServerInput = z.discriminatedUnion('type', [
  StdioServer,
  z.strictObject({ type: z.literal('http'), url: ServerUrl, auth: z.discriminatedUnion('type', [NoAuth, TokenAuth, OAuthInput]).default({ type: 'none' }) }),
]);

export function oauth(input: {
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  scope?: string | undefined;
  authorizeParams?: Record<string, string>;
}): OAuth {
  const { clientId, clientSecret, scope, authorizeParams = {} } = input;
  return {
    type: 'oauth',
    authorizeParams,
    ownClient: clientId !== undefined,
    ...(scope && { scope }),
    ...(clientId !== undefined && { client: { client_id: clientId, ...(clientSecret && { client_secret: clientSecret }) } }),
  };
}

export function secretsOf({ server }: Pick<Connector, 'server'>): string[] {
  if (server.type === 'stdio') return Object.values(server.secretEnv);
  if (server.type === 'tailnet') return [];
  if (server.auth.type === 'token') return [server.auth.token];
  return server.auth.type === 'oauth' ? grantSecrets(server.auth) : [];
}

export function grantSecrets({ client, tokens }: Grant): string[] {
  const values = [client?.client_secret, client?.['registration_access_token'], tokens?.access_token, tokens?.refresh_token, tokens?.['id_token']];
  const secrets = values.filter((value) => typeof value === 'string');
  if (secrets.some((secret) => secret.length > MAX_SECRET_LENGTH)) throw new Error(`the server gave a token of more than ${MAX_SECRET_LENGTH} characters`);
  return secrets;
}

export class ConnectorStore {
  readonly #home: string;
  #connectors: ReadonlyMap<string, Connector>;
  #closed = false;

  constructor(home: string) {
    this.#home = home;
    const stored = readSecretsFile(home)[CONNECTORS_KEY] ?? {};
    this.#connectors = new Map(Object.entries(Stored.parse(stored)));
    if (Object.values(stored).some((connector) => EarlierTailscale.safeParse(connector).success)) this.#save(this.#connectors);
  }

  entries = (): [string, Connector][] => [...this.#connectors];
  get = (name: string): Connector | undefined => this.#connectors.get(name);

  put(name: string, connector: Connector): void {
    this.#save(new Map(this.#connectors).set(name, Connector.parse(connector)));
  }

  remove(name: string): void {
    this.#save(new Map([...this.#connectors].filter(([other]) => other !== name)));
  }

  close(): void {
    this.#closed = true;
  }

  #save(next: ReadonlyMap<string, Connector>): void {
    if (this.#closed) throw new Error('the daemon is stopping, so it saves no more connectors');
    writeSecretsFile(this.#home, { ...readSecretsFile(this.#home), [CONNECTORS_KEY]: Object.fromEntries(next) });
    this.#connectors = next;
  }
}
