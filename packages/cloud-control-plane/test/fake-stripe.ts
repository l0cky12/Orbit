import { createHmac, randomUUID } from 'node:crypto';
import { serve, type Listening, type Reply } from './server.ts';

export interface FakeSubscription {
  id: string;
  customer: string;
  status: string;
  price: string;
  cancelAt: number | null;
}

interface FakeCheckout {
  readonly id: string;
  readonly customer: string;
  readonly price: string;
  readonly methods: string[];
  status: 'open' | 'complete' | 'expired';
}

const listOf = (data: readonly unknown[], url: string) => ({ object: 'list', data, has_more: false, url });

export class FakeStripe implements Listening {
  readonly subscriptions = new Map<string, FakeSubscription>();
  readonly checkouts: FakeCheckout[] = [];
  readonly customers: { id: string; email: string }[] = [];
  readonly webhookSecret: string;
  webhookUrl: string | null = null;
  beforeAnswer: (line: string) => void = () => {};
  #server!: Listening;

  private constructor(webhookSecret: string) {
    this.webhookSecret = webhookSecret;
  }

  static async start(webhookSecret: string, port = 0): Promise<FakeStripe> {
    const stripe = new FakeStripe(webhookSecret);
    stripe.#server = await serve((method, url, body) => stripe.#visit(method, url) ?? stripe.#answer(method, url, new URLSearchParams(body)), port);
    return stripe;
  }

  get url(): string {
    return this.#server.url;
  }

  close(): void {
    this.#server.close();
  }

  subscribe(customer: string, price: string, status = 'active'): FakeSubscription {
    const subscription = { id: `sub_${randomUUID().slice(0, 8)}`, customer, status, price, cancelAt: null };
    this.subscriptions.set(subscription.id, subscription);
    return subscription;
  }

  pay(customer?: string): FakeSubscription {
    const checkout = this.checkouts.findLast(({ status, customer: owner }) => status === 'open' && owner === (customer ?? owner));
    if (!checkout) throw new Error('no checkout page is open');
    return this.#complete(checkout);
  }

  #complete(checkout: FakeCheckout): FakeSubscription {
    checkout.status = 'complete';
    return this.subscribe(checkout.customer, checkout.price);
  }

  signed(type: string, object: unknown, { secret = this.webhookSecret, at = Math.floor(Date.now() / 1000) } = {}): { body: string; signature: string } {
    const body = JSON.stringify({ id: `evt_${randomUUID().slice(0, 8)}`, object: 'event', type, data: { object } });
    return { body, signature: `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}` };
  }

  #visit(method: string, { pathname, searchParams }: URL): Promise<Reply> | null {
    const [, page, id] = /^\/(pay|portal)\/(\w+)$/.exec(pathname) ?? [];
    if (method !== 'GET' || !id) return null;
    if (page === 'pay') {
      const checkout = this.checkouts.find((each) => each.id === id);
      if (checkout?.status !== 'open') return Promise.resolve({ status: 404 });
      return this.#send('checkout.session.completed', this.#complete(checkout));
    }
    const subscription = [...this.subscriptions.values()].findLast(({ customer }) => customer === id);
    if (!subscription) return Promise.resolve({ status: 404 });
    subscription.status = searchParams.get('status') ?? subscription.status;
    subscription.price = searchParams.get('price') ?? subscription.price;
    return this.#send(subscription.status === 'canceled' ? 'customer.subscription.deleted' : 'customer.subscription.updated', subscription);
  }

  async #send(type: string, object: unknown): Promise<Reply> {
    if (!this.webhookUrl) return { status: 404 };
    const { body, signature } = this.signed(type, object);
    const { status } = await fetch(this.webhookUrl, { method: 'POST', headers: { 'stripe-signature': signature }, body });
    return { status, body: { type } };
  }

  #answer(method: string, { pathname, searchParams }: URL, form: URLSearchParams) {
    const customer = searchParams.get('customer');
    this.beforeAnswer(`${method} ${pathname}`);
    switch (`${method} ${pathname}`) {
      case 'POST /v1/customers': {
        const created = { id: `cus_${randomUUID().slice(0, 8)}`, email: form.get('email') ?? '' };
        this.customers.push(created);
        return { body: { object: 'customer', ...created } };
      }
      case 'GET /v1/subscriptions':
        return { body: listOf([...this.subscriptions.values()].filter((each) => each.customer === customer).map(viewOf), pathname) };
      case 'GET /v1/checkout/sessions':
        return { body: listOf(this.checkouts.filter((each) => each.customer === customer && each.status === searchParams.get('status')), pathname) };
      case 'POST /v1/checkout/sessions': {
        const checkout: FakeCheckout = { id: `cs_${randomUUID().slice(0, 8)}`, customer: form.get('customer') ?? '', price: form.get('line_items[0][price]') ?? '', methods: form.getAll('allowed_payment_method_types[0]'), status: 'open' };
        this.checkouts.push(checkout);
        return { body: { ...checkout, url: `${this.url}/pay/${checkout.id}` } };
      }
      case 'POST /v1/billing_portal/sessions':
        return { body: { id: 'bps_1', url: `${this.url}/portal/${form.get('customer')}` } };
    }
    const [, id] = /^\/v1\/checkout\/sessions\/(\w+)\/expire$/.exec(pathname) ?? [];
    const checkout = this.checkouts.find((each) => each.id === id);
    if (!checkout) return { status: 404, body: { error: { type: 'invalid_request_error', message: `${method} ${pathname}` } } };
    if (checkout.status !== 'open') return { status: 400, body: { error: { type: 'invalid_request_error', message: 'Only open sessions can be expired.' } } };
    checkout.status = 'expired';
    return { body: checkout };
  }
}

const viewOf = ({ id, customer, status, price, cancelAt }: FakeSubscription) => ({
  id,
  object: 'subscription',
  customer,
  status,
  cancel_at: cancelAt,
  items: listOf([{ id: `si_${id}`, price: { id: price } }], '/v1/subscription_items'),
});
