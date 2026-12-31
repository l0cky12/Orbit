import { once } from 'node:events';
import { isIP, type AddressInfo } from 'node:net';
import { Accounts } from './accounts.ts';
import { Billing, stripeClient } from './billing.ts';
import { Boxes } from './boxes.ts';
import type { Config } from './config.ts';
import { connectTokens } from './connect-token.ts';
import { log, nameOf } from './errors.ts';
import { createApi } from './http.ts';
import type { BoxImage, BoxProvider } from './provider.ts';
import { flyProvider } from './providers/fly.ts';
import { hetznerProvider } from './providers/hetzner.ts';
import { Store } from './store.ts';

const SWEEP_MS = 60_000;
const REFRESH_MS = 60 * 60_000;
const DRAIN_MS = 10_000;

function providerFor(config: Config): BoxProvider {
  const box: BoxImage = { image: config.BOX_IMAGE, port: config.BOX_PORT, issuer: config.PUBLIC_ORIGIN, homeCli: config.HOME_CLI };
  return config.BOX_PROVIDER === 'fly' ? flyProvider(config, box) : hetznerProvider(config, box);
}

export interface Service {
  readonly url: string;
  readonly boxes: Boxes;
  refresh(): Promise<void>;
  stop(): Promise<void>;
}

export async function startService(config: Config, provider = providerFor(config)): Promise<Service> {
  const { plans, PUBLIC_ORIGIN: origin } = config;
  const store = new Store(config.DATABASE_PATH, config.BOX_PROVIDER);
  const tokens = await connectTokens(config.CONNECT_SIGNING_KEY, origin);
  const boxes = new Boxes({ store, plans, provider, tokens, confirm: (accountId) => billing.confirm(accountId) });
  const billing: Billing = new Billing({
    stripe: stripeClient(config.STRIPE_SECRET_KEY, config.STRIPE_API_ORIGIN),
    webhookSecret: config.STRIPE_WEBHOOK_SECRET,
    store,
    plans,
    origin,
    onChange: (accountId) => boxes.poke(accountId),
  });
  const { server, idle } = createApi({ accounts: new Accounts(store), billing, boxes, tokens, plans, clientIpHeader: config.CLIENT_IP_HEADER });
  server.listen(config.PORT, config.HOST);
  await once(server, 'listening');

  const stopping = new AbortController();
  let initial: 'pending' | 'retry' | 'ready' = 'pending';
  let refreshed = Promise.resolve();
  const refresh = () => {
    const run = refreshed.then(async () => {
      if (stopping.signal.aborted) return;
      if (initial === 'retry') initial = 'pending';
      await billing.refresh(stopping.signal);
      if (stopping.signal.aborted) return;
      boxes.audit();
      initial = 'ready';
    });
    // Keep the queue drainable even when enumeration or the audit itself fails.
    refreshed = run.catch((error: unknown) => {
      if (initial !== 'ready') initial = 'retry';
      log('refresh_failed', { error: nameOf(error) });
    });
    return run;
  };
  // Nothing starts from what the database remembers before Stripe had the chance to correct it.
  void refresh();
  const sweep = () => {
    if (initial === 'retry') return void refresh();
    if (initial !== 'ready') return;
    try {
      boxes.sweep();
    } catch (error) {
      log('sweep_failed', { error: nameOf(error) });
    }
  };
  const timers = [setInterval(sweep, SWEEP_MS), setInterval(() => void refresh(), REFRESH_MS)];
  let stopped: Promise<void> | undefined;
  async function stop(): Promise<void> {
    timers.forEach(clearInterval);
    stopping.abort();
    const closed = once(server, 'close');
    server.close();
    const cut = setTimeout(() => server.closeAllConnections(), DRAIN_MS);
    await closed;
    clearTimeout(cut);
    // A request can still be at work after its connection is gone.
    await idle();
    await refreshed;
    await billing.idle();
    await boxes.idle();
    store.close();
  }
  const host = isIP(config.HOST) === 6 ? `[${config.HOST}]` : config.HOST;
  return {
    url: `http://${host}:${(server.address() as AddressInfo).port}`,
    boxes,
    refresh,
    stop: () => (stopped ??= stop()),
  };
}
