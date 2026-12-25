import { isDeepStrictEqual } from 'node:util';
import Stripe from 'stripe';
import { ApiError, log, nameOf } from './errors.ts';
import { isLive, standingOf, type Plan, type PlanId, type Plans, type Subscription } from './plans.ts';
import { Queues } from './queue.ts';
import type { Account, Store } from './store.ts';

export function stripeClient(secretKey: string, apiOrigin: string): Stripe {
  const { protocol, hostname, port } = new URL(apiOrigin);
  return new Stripe(secretKey, {
    protocol: protocol === 'http:' ? 'http' : 'https',
    host: hostname,
    port: port || (protocol === 'http:' ? 80 : 443),
    timeout: 15_000,
    maxNetworkRetries: 2,
    telemetry: false,
  });
}

const byId = (subscriptions: readonly Subscription[]) => new Map(subscriptions.map((subscription) => [subscription.id, subscription]));

interface BillingOptions {
  readonly stripe: Stripe;
  readonly webhookSecret: string;
  readonly store: Store;
  readonly plans: Plans;
  readonly origin: string;
  readonly onChange: (accountId: string) => void;
}

export class Billing {
  readonly #options: BillingOptions;
  readonly #queues = new Queues();

  constructor(options: BillingOptions) {
    this.#options = options;
  }

  checkout(account: Account, plan: Plan): Promise<string> {
    return this.#queues.run(account.id, async () => {
      const { stripe, store, origin } = this.#options;
      const customer = await this.#customerOf(account);
      // An open page can take a payment at any moment. The pages close first, so a payment that was faster shows up in the subscriptions.
      await this.#closePages(customer);
      await this.#sync(account.id, customer);
      const standings = store.subscriptions(account.id).map(standingOf);
      if (standings.some(isLive)) throw new ApiError(409, 'already_subscribed', 'You already have a plan. Change it under Manage billing.');
      if (standings.includes('on_hold')) throw new ApiError(409, 'plan_on_hold', 'Your plan is on hold. Pay its open invoice under Manage billing.');
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer,
        // A bank debit can fail days after Stripe calls the subscription active, and the boxes would have run for free.
        allowed_payment_method_types: ['card'],
        client_reference_id: account.id,
        line_items: [{ price: plan.priceIds[0], quantity: 1 }],
        success_url: `${origin}/billing/done`,
        cancel_url: `${origin}/billing/canceled`,
      });
      if (!session.url) throw new Error('Stripe gave no address for the checkout page');
      return session.url;
    });
  }

  async portal(account: Account): Promise<string> {
    const { stripe, store, origin } = this.#options;
    const customer = store.account(account.id)?.stripeCustomerId;
    if (!customer) throw new ApiError(409, 'no_billing', 'There is nothing to manage yet. Choose a plan first.');
    return (await stripe.billingPortal.sessions.create({ customer, return_url: `${origin}/billing/done` })).url;
  }

  /**
   * An event only says that something changed for a customer. Stripe repeats events and sends them out of order,
   * so the subscriptions are read from Stripe each time.
   */
  async receive(body: Buffer, signature: string): Promise<void> {
    const { stripe, webhookSecret, store } = this.#options;
    let event: Stripe.Event;
    try {
      event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret);
    } catch (error) {
      if (error instanceof Stripe.errors.StripeSignatureVerificationError) throw new ApiError(400, 'bad_signature', 'The Stripe signature is not valid.');
      throw new ApiError(400, 'bad_event', 'The body is not a Stripe event.');
    }
    const { customer } = event.data.object as { customer?: string | { id: string } | null };
    const customerId = typeof customer === 'string' ? customer : customer?.id;
    const account = customerId ? store.accountByCustomer(customerId) : null;
    if (!customerId || !account) return log('stripe_event_without_account', { type: event.type, id: event.id });
    await this.#queues.run(account.id, () => this.#syncKnown(account.id, customerId));
    log('stripe_event', { type: event.type, id: event.id });
  }

  /** Reads the plan from Stripe before it is used, because the event of a cancellation can be late or lost. */
  async confirm(accountId: string): Promise<void> {
    const customer = this.#options.store.account(accountId)?.stripeCustomerId;
    if (customer) await this.#queues.run(accountId, () => this.#sync(accountId, customer));
  }

  /** Finds changes whose events never arrived. */
  async refresh(stopping: AbortSignal): Promise<void> {
    for (const { accountId, customerId } of this.#options.store.customers()) {
      if (stopping.aborted) return;
      await this.#queues
        .run(accountId, () => this.#syncKnown(accountId, customerId))
        .catch((error: unknown) => log('stripe_refresh_failed', { account: accountId, error: nameOf(error) }));
    }
  }

  idle(): Promise<void> {
    return this.#queues.idle();
  }

  async #closePages(customer: string): Promise<void> {
    const { stripe } = this.#options;
    const open = await stripe.checkout.sessions.list({ customer, status: 'open' }).autoPagingToArray({ limit: 100 });
    for (const { id } of open) {
      try {
        await stripe.checkout.sessions.expire(id);
      } catch (error) {
        const isClosed = error instanceof Stripe.errors.StripeInvalidRequestError;
        if (!isClosed) throw error;
      }
    }
  }

  async #customerOf({ id, email }: Account): Promise<string> {
    const { stripe, store } = this.#options;
    const known = store.account(id)?.stripeCustomerId;
    if (known) return known;
    const customer = await stripe.customers.create({ email, metadata: { orbit_account: id } }, { idempotencyKey: `orbit-customer-${id}` });
    store.setCustomer(id, customer.id);
    return customer.id;
  }

  /** Fails when a customer pays for something that the configuration does not name. Stripe repeats the event until the operator adds the price. */
  async #syncKnown(accountId: string, customer: string): Promise<void> {
    const unknown = await this.#sync(accountId, customer);
    if (unknown.length > 0) throw new Error(`no configured plan has the price of ${unknown.join(', ')}`);
  }

  /** Returns the live subscriptions whose price is in no configured plan. */
  async #sync(accountId: string, customer: string): Promise<string[]> {
    const { stripe, store, onChange } = this.#options;
    const found = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 }).autoPagingToArray({ limit: 1_000 });
    const before = store.subscriptions(accountId);
    const known = new Map(before.map(({ id, plan }) => [id, plan]));
    const unknown: string[] = [];
    const subscriptions = found.map(({ id, status, items, cancel_at }): Subscription => {
      let plan = this.#planOf(items.data.map(({ price }) => price.id));
      if (plan === null && isLive(standingOf({ status }))) {
        unknown.push(id);
        plan = known.get(id) ?? null;
      }
      return { id, plan, status, endsAt: cancel_at === null ? null : cancel_at * 1000 };
    });
    store.replaceSubscriptions(accountId, subscriptions);
    if (!isDeepStrictEqual(byId(before), byId(subscriptions))) onChange(accountId);
    return unknown;
  }

  #planOf(prices: readonly string[]): PlanId | null {
    return this.#options.plans.find(({ priceIds }) => prices.some((price) => priceIds.includes(price)))?.id ?? null;
  }
}
