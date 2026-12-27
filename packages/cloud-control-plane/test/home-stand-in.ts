import { once } from 'node:events';
import { readConfig } from '../src/config.ts';
import { newBoxEnv } from '../src/provider.ts';
import { startService } from '../src/service.ts';
import { baseEnv } from './env.ts';
import { FakeStripe } from './fake-stripe.ts';
import { serve } from './server.ts';

// The live runner launches the real box processes. Billing and machine allocation stay on loopback.
async function freePort() {
  const reservation = await serve(() => ({}));
  reservation.close();
  return new URL(reservation.url).port;
}

if (!process.send) throw new Error('Run this through npm run verify:live -- home');
const port = await freePort();
const stripe = await FakeStripe.start(baseEnv.STRIPE_WEBHOOK_SECRET);
const issuer = 'http://127.0.0.1:' + port;
const config = readConfig({ ...baseEnv, PUBLIC_ORIGIN: issuer, STRIPE_API_ORIGIN: stripe.url, PORT: port });
const service = await startService(config, {
  async createBox(id, account) {
    if (!account) throw new Error('Expected a private box');
    const port = Number(await freePort());
    process.send?.({ env: newBoxEnv(id, { port, issuer, image: config.BOX_IMAGE }, account) });
    return { url: 'http://127.0.0.1:' + port };
  },
  async startBox() {},
  async stopBox() {},
  async destroyBox() {},
});
stripe.webhookUrl = service.url + '/v1/stripe/webhook';
process.send({ url: service.url, stripe: stripe.url });
await once(process, 'disconnect');
await service.stop();
stripe.close();
