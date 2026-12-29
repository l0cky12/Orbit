import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Accounts } from './accounts.ts';
import type { Billing } from './billing.ts';
import type { Boxes } from './boxes.ts';
import type { ConnectTokens } from './connect-token.ts';
import { ApiError, log, nameOf } from './errors.ts';
import { Homes } from './home.ts';
import { PLAN_IDS, type Plans } from './plans.ts';
import { RateLimit } from './rate-limit.ts';
import type { Account } from './store.ts';

const MAX_BODY_BYTES = 16_384;
const MAX_EVENT_BYTES = 1_048_576;
const WINDOW_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const Credentials = z.strictObject({ email: z.email().max(254).toLowerCase(), password: z.string().max(200) });
const NewCredentials = Credentials.extend({ password: z.string().min(12, 'must have at least 12 characters').max(200) });
const ChoosePlan = z.strictObject({ plan: z.enum(PLAN_IDS) });
const NewBox = z.strictObject({ name: z.string().trim().min(1).max(60) });

interface Deps {
  readonly accounts: Accounts;
  readonly billing: Billing;
  readonly boxes: Boxes;
  readonly tokens: ConnectTokens;
  readonly plans: Plans;
  readonly clientIpHeader?: string | undefined;
}

interface Call {
  readonly request: IncomingMessage;
  readonly id: string;
  readonly token: string;
}
type Answer = { readonly status?: number; readonly body: unknown } | { readonly page: string };
type Open = (call: Call) => Answer | Promise<Answer>;
type SignedIn = (account: Account, call: Call) => Answer | Promise<Answer>;

async function readBytes(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new ApiError(413, 'too_large', 'The request is too large.');
  return Buffer.concat(chunks);
}

async function readJson<T extends z.ZodType>(request: IncomingMessage, schema: T): Promise<z.infer<T>> {
  const text = (await readBytes(request, MAX_BODY_BYTES)).toString('utf8');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Send a JSON body.');
  }
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new ApiError(400, 'invalid_request', `${issue?.path.join('.') || 'The body'}: ${issue?.message ?? 'is not valid'}`);
}

const bearerOf = ({ headers }: IncomingMessage) => /^Bearer (\S+)$/.exec(headers.authorization ?? '')?.[1] ?? '';

export function createApi({ accounts, billing, boxes, tokens, plans, clientIpHeader }: Deps): { server: Server; idle(): Promise<void> } {
  const byAddress = new RateLimit(20, WINDOW_MS);
  const billingPages = new RateLimit(20, WINDOW_MS);
  const newBoxes = new RateLimit(30, DAY_MS);
  const homes = new Homes(accounts, boxes, tokens);

  const clientOf = ({ headers, socket }: IncomingMessage) => {
    const named = clientIpHeader && headers[clientIpHeader];
    return (typeof named === 'string' && named) || socket.remoteAddress || 'unknown';
  };

  const signedIn = (run: SignedIn): Open => (call) => {
    const account = accounts.of(call.token);
    if (!account) throw new ApiError(401, 'signed_out', 'Sign in first.');
    return run(account, call);
  };

  const accountOf = ({ id, email }: Account) => {
    const { plan, standing, quota, endsAt } = boxes.entitlement(id);
    return {
      email,
      plan: plan?.id ?? null,
      standing,
      quota,
      endsAt: endsAt === null ? null : new Date(endsAt).toISOString(),
      plans: plans.map(({ id, name, boxes }) => ({ id, name, boxes })),
      boxes: boxes.list(id),
    };
  };
  const accountView = (account: Account): Answer => ({ body: accountOf(account) });

  const enter = (schema: typeof Credentials, open: (email: string, password: string) => Promise<string>): Open => async ({ request }) => {
    byAddress.take(clientOf(request));
    const { email, password } = await readJson(request, schema);
    const token = await open(email, password);
    const account = accounts.of(token);
    if (!account) throw new Error('a new session has no account');
    return { status: 201, body: { token, account: accountOf(account) } };
  };

  const routes: Readonly<Record<string, Open>> = {
    'GET /healthz': () => ({ body: { status: 'ok' } }),
    'GET /.well-known/jwks.json': () => ({ body: tokens.jwks }),
    'GET /billing/done': () => ({ page: 'Your billing is up to date. You can close this page and go back to Skydocked.' }),
    'GET /billing/canceled': () => ({ page: 'Nothing was charged. You can close this page and go back to Skydocked.' }),
    'POST /v1/accounts': enter(NewCredentials, (email, password) => accounts.signUp(email, password)),
    'POST /v1/sessions': enter(Credentials, (email, password) => accounts.signIn(email, password)),
    'DELETE /v1/sessions/current': signedIn((_, { token }) => {
      accounts.signOut(token);
      return { body: { signedOut: true } };
    }),
    'GET /v1/account': signedIn(accountView),
    'POST /v1/billing/checkout': signedIn(async (account, { request }) => {
      billingPages.take(account.id);
      const chosen = await readJson(request, ChoosePlan);
      const plan = plans.find(({ id }) => id === chosen.plan);
      if (!plan) throw new ApiError(400, 'invalid_request', 'There is no such plan.');
      return { status: 201, body: { url: await billing.checkout(account, plan) } };
    }),
    'POST /v1/billing/portal': signedIn(async (account) => {
      billingPages.take(account.id);
      return { status: 201, body: { url: await billing.portal(account) } };
    }),
    'POST /v1/stripe/webhook': async ({ request }) => {
      await billing.receive(await readBytes(request, MAX_EVENT_BYTES), String(request.headers['stripe-signature'] ?? ''));
      return { body: { received: true } };
    },
    'POST /v1/boxes': signedIn(async (account, { request }) => {
      const { name } = await readJson(request, NewBox);
      newBoxes.take(account.id);
      await billing.confirm(account.id);
      boxes.create(account.id, name);
      return { ...accountView(account), status: 202 };
    }),
    'DELETE /v1/boxes/:id': signedIn((account, { id }) => {
      boxes.remove(account.id, id);
      return { ...accountView(account), status: 202 };
    }),
    'POST /v1/boxes/:id/restart': signedIn(async (account, { id }) => {
      // Without an answer from Stripe the box could not start again, so then it does not stop either.
      await billing.confirm(account.id);
      boxes.restart(account.id, id);
      return { ...accountView(account), status: 202 };
    }),
    'POST /v1/boxes/:id/connect': signedIn(async (account, { id }) => ({ status: 201, body: await boxes.connect(account.id, id) })),
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<Answer | null> {
    const token = bearerOf(request);
    const operation = request.method + ' ' + request.url;
    if (operation === 'POST /v1/home/login') {
      byAddress.take(clientOf(request));
      const { email, password } = await readJson(request, Credentials);
      return { body: await homes.login(email, password) };
    }
    if (operation === 'GET /v1/home/account') return { body: { account: homes.account(token) } };
    if (operation === 'DELETE /v1/home/session') return { body: await homes.logout(token) };
    if (token.startsWith('oh_') || request.url?.startsWith('/v1/home/')) {
      await homes.forward(request, response, token);
      return null;
    }
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const [, id = ''] = /^\/v1\/boxes\/([a-z0-9]+)(?:\/|$)/.exec(pathname) ?? [];
    const route = routes[`${request.method} ${id ? pathname.replace(id, ':id') : pathname}`];
    if (!route) throw new ApiError(404, 'not_found', 'There is nothing here.');
    return route({ request, id, token });
  }

  function send(response: ServerResponse, answer: Answer): void {
    const common = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
    if ('page' in answer) {
      response.writeHead(200, { ...common, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'" });
      response.end(`<!doctype html><title>Skydocked Cloud</title>
<svg width="40" height="40" viewBox="0 0 100 100" role="img" aria-label="Skydocked Cloud"><path fill="#583ddd" d="M75 13.75A44 44 0 1 0 94 50V27L78 39Q69 36 60 39L43 28V51Q43 62 54 68C26 73 20 49 31 32Q44 14 75 13.75Z"/></svg>
<p>${answer.page}</p>`);
      return;
    }
    response.writeHead(answer.status ?? 200, { ...common, 'content-type': 'application/json' });
    response.end(JSON.stringify(answer.body));
  }

  const atWork = new Set<Promise<void>>();
  const server = createServer((request, response) => {
    const work = handle(request, response).then(
      (answer) => { if (answer) send(response, answer); },
      (error: unknown) => {
        const known = error instanceof ApiError ? error : null;
        if (!known) log('request_failed', { method: request.method, error: nameOf(error) });
        const { status, code, message } = known ?? new ApiError(500, 'internal_error', 'Skydocked Cloud could not do this. Try again later.');
        send(response, { status, body: { error: code, message } });
      },
    );
    atWork.add(work);
    void work.finally(() => atWork.delete(work));
  });
  return {
    server,
    async idle() {
      while (atWork.size > 0) await Promise.all(atWork);
    },
  };
}
