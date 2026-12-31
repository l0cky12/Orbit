import { generateKeyPairSync } from 'node:crypto';

export const PRICES = { starter: 'price_starter', pro: 'price_pro', team: 'price_team' } as const;

export const baseEnv = {
  PUBLIC_ORIGIN: 'https://cloud.skydocked.test',
  PORT: '0',
  DATABASE_PATH: ':memory:',
  CONNECT_SIGNING_KEY: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  STRIPE_SECRET_KEY: 'sk_test_stand_in',
  STRIPE_WEBHOOK_SECRET: 'whsec_stand_in',
  STRIPE_PRICE_STARTER: PRICES.starter,
  STRIPE_PRICE_PRO: PRICES.pro,
  STRIPE_PRICE_TEAM: PRICES.team,
  BOX_IMAGE: 'registry.example/orbit-box:debian13',
  BOX_PROVIDER: 'fly',
  FLY_API_TOKEN: 'fly-stand-in',
  FLY_ORG: 'skydocked',
};
