import { onTestFinished } from 'vitest';
import { readConfig } from '../src/config.ts';
import type { BoxProvider } from '../src/provider.ts';
import { startService } from '../src/service.ts';
import { baseEnv, PRICES } from './env.ts';
import { FakeStripe } from './fake-stripe.ts';

export const PASSWORD = 'correct horse battery';

export class FakeProvider implements BoxProvider {
  readonly boxes = new Map<string, 'on' | 'off'>();
  readonly calls: string[] = [];
  /** The account that each box was created for as a Home box. Ordinary boxes are not in it. */
  readonly homes = new Map<string, string>();
  failing = new Set<string>();
  before: (call: string, id: string) => Promise<void> | void = () => {};

  async #do(call: string, id: string) {
    this.calls.push(call);
    await this.before(call, id);
    if (this.failing.has(call)) throw new Error(`${call} ${id} failed`);
  }

  async createBox(id: string, homeAccountId?: string) {
    await this.#do('create', id);
    if (homeAccountId !== undefined) this.homes.set(id, homeAccountId);
    this.boxes.set(id, 'on');
    return { url: `https://${id}.boxes.test` };
  }

  async startBox(id: string) {
    await this.#do('start', id);
    this.boxes.set(id, 'on');
  }

  async stopBox(id: string) {
    await this.#do('stop', id);
    if (this.boxes.has(id)) this.boxes.set(id, 'off');
  }

  async destroyBox(id: string) {
    await this.#do('destroy', id);
    this.boxes.delete(id);
  }

  get running(): number {
    return [...this.boxes.values()].filter((state) => state === 'on').length;
  }
}

export interface AccountBody {
  email: string;
  plan: string | null;
  standing: string;
  quota: number;
  endsAt: string | null;
  boxes: { id: string; name: string; status: string }[];
}

export async function start(env: Partial<Record<keyof typeof baseEnv | 'CLIENT_IP_HEADER' | 'BOX_QUOTA_PRO', string>> = {}) {
  const stripe = await FakeStripe.start(baseEnv.STRIPE_WEBHOOK_SECRET);
  const provider = new FakeProvider();
  const service = await startService(readConfig({ ...baseEnv, STRIPE_API_ORIGIN: stripe.url, ...env }), provider);
  onTestFinished(async () => {
    await service.stop();
    stripe.close();
  });

  const send = (method: string, path: string, token = '', body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${service.url}${path}`, {
      method,
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
  const ask = async <T = Record<string, unknown>>(method: string, path: string, token = '', body?: unknown) => {
    const response = await send(method, path, token, body);
    return { status: response.status, body: (await response.json()) as T };
  };
  const deliver = async (type: string, object: unknown, options?: Parameters<FakeStripe['signed']>[2]) => {
    const { body, signature } = stripe.signed(type, object, options);
    const response = await send('POST', '/v1/stripe/webhook', '', body, { 'stripe-signature': signature });
    return response.status;
  };

  async function customer(email = 'ada@example.com') {
    const { body } = await ask<{ token: string }>('POST', '/v1/accounts', '', { email, password: PASSWORD });
    const { token } = body;
    const account = async () => (await ask<AccountBody>('GET', '/v1/account', token)).body;
    const settled = async () => {
      await service.boxes.idle();
      return account();
    };
    return {
      token,
      account,
      settled,
      checkout: (plan: string) => ask<{ url: string; error: string }>('POST', '/v1/billing/checkout', token, { plan }),
      async subscribe(plan: keyof typeof PRICES) {
        await ask('POST', '/v1/billing/checkout', token, { plan });
        const subscription = stripe.pay();
        await deliver('checkout.session.completed', { customer: subscription.customer });
        await service.boxes.idle();
        return subscription;
      },
      create: (name = 'box') => ask<AccountBody & { error: string }>('POST', '/v1/boxes', token, { name }),
      act: (method: string, path: string) => ask<AccountBody & { error: string; token: string; url: string; expiresAt: string }>(method, path, token, {}),
    };
  }

  return { stripe, provider, service, send, ask, deliver, customer };
}
