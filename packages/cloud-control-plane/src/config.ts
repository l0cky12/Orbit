import { createPrivateKey, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { PLAN_IDS, type Plans } from './plans.ts';

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

const Origin = z
  .url({ abort: true })
  .refine((text) => {
    const { protocol, hostname } = new URL(text);
    return protocol === 'https:' || (protocol === 'http:' && LOOPBACK.includes(hostname));
  }, 'must use https, except on this computer')
  .refine((text) => new URL(text).origin === text, 'must be an origin without a path or a final slash');

const Quota = z.coerce.number().int().min(1).max(1_000);
const Prices = z.string().regex(/^price_\w+(,price_\w+)*$/, 'must be one or more Stripe price IDs with commas between them');
const Label = z.string().regex(/^[a-z0-9-]+$/);

function readKey(pem: string): KeyObject | null {
  try {
    return createPrivateKey(pem);
  } catch {
    return null;
  }
}

const Shared = z.object({
  PUBLIC_ORIGIN: Origin,
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65_535).default(8787),
  DATABASE_PATH: z.string().min(1).default('control-plane.sqlite'),
  /** Set this only behind a proxy that overwrites the header, because a client can send any header. */
  CLIENT_IP_HEADER: z.string().toLowerCase().optional(),
  CONNECT_SIGNING_KEY: z.string().transform((pem, context): KeyObject => {
    const key = readKey(pem.replaceAll('\\n', '\n'));
    if (key?.asymmetricKeyType === 'ed25519') return key;
    context.addIssue({ code: 'custom', message: 'must be an Ed25519 private key in PEM form' });
    return z.NEVER;
  }),
  STRIPE_SECRET_KEY: z.string().regex(/^(sk|rk)_/, 'must be a Stripe secret or restricted key'),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_'),
  STRIPE_API_ORIGIN: Origin.default('https://api.stripe.com'),
  STRIPE_PRICE_STARTER: Prices,
  STRIPE_PRICE_PRO: Prices,
  STRIPE_PRICE_TEAM: Prices,
  BOX_QUOTA_STARTER: Quota.default(1),
  BOX_QUOTA_PRO: Quota.default(3),
  BOX_QUOTA_TEAM: Quota.default(10),
  BOX_IMAGE: z.string().regex(/^[\w./:@-]+$/, 'must be an image reference'),
  BOX_PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  HOME_CLI: z.enum(['0', '1']).default('0').transform((value) => value === '1'),
});

const Fly = z.object({
  BOX_PROVIDER: z.literal('fly'),
  FLY_API_TOKEN: z.string().min(1),
  FLY_API_ORIGIN: Origin.default('https://api.machines.dev'),
  FLY_ORG: Label,
  FLY_REGION: Label.default('iad'),
  FLY_MEMORY_MB: z.coerce.number().int().positive().multipleOf(256).default(2_048),
  FLY_VOLUME_GB: z.coerce.number().int().min(1).default(10),
});

const Hetzner = z.object({
  BOX_PROVIDER: z.literal('hetzner'),
  HETZNER_API_TOKEN: z.string().min(1),
  HETZNER_API_ORIGIN: Origin.default('https://api.hetzner.cloud'),
  HETZNER_DNS_ZONE: z.hostname(),
  HETZNER_LOCATION: Label.default('nbg1'),
  HETZNER_SERVER_TYPE: Label.default('cx23'),
});

export type FlyConfig = z.infer<typeof Fly>;
export type HetznerConfig = z.infer<typeof Hetzner>;
export type Config = z.infer<typeof Shared> & { readonly plans: Plans } & (FlyConfig | HetznerConfig);

const NAMES = { starter: 'Starter', pro: 'Pro', team: 'Team' } as const;

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = Shared.and(z.discriminatedUnion('BOX_PROVIDER', [Fly, Hetzner])).safeParse(set);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(({ path, message }) => `  ${path.join('.')}: ${message}`);
    throw new Error(`The configuration is not usable.\n${problems.join('\n')}`);
  }
  const { data } = parsed;
  const plans = PLAN_IDS.map((id) => {
    const key = id.toUpperCase() as Uppercase<typeof id>;
    const priceIds = data[`STRIPE_PRICE_${key}`].split(',') as [string, ...string[]];
    return { id, name: NAMES[id], boxes: data[`BOX_QUOTA_${key}`], priceIds };
  });
  const prices = plans.flatMap(({ priceIds }) => priceIds);
  if (new Set(prices).size !== prices.length) throw new Error('The configuration uses one Stripe price for two plans.');
  return { ...data, plans };
}
