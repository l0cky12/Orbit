import { describe, expect, it } from 'vitest';
import { start } from './harness.ts';

describe('Stripe webhooks', () => {
  it('accept an event that Stripe signed, and give the customer the plan', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    expect(await ada.account()).toMatchObject({ plan: null, standing: 'none', quota: 0 });
    await ada.checkout('pro');
    const { customer } = skydocked.stripe.pay();
    expect(await skydocked.deliver('checkout.session.completed', { customer })).toBe(200);
    expect(await ada.account()).toMatchObject({ plan: 'pro', standing: 'good', quota: 3 });
  });

  it('refuse an event with a wrong, old, changed or missing signature, and change nothing', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.checkout('team');
    const object = { customer: skydocked.stripe.pay().customer };
    const type = 'checkout.session.completed';
    expect(await skydocked.deliver(type, object, { secret: 'whsec_of_someone_else' })).toBe(400);
    expect(await skydocked.deliver(type, object, { at: Math.floor(Date.now() / 1000) - 3_600 })).toBe(400);
    const { body, signature } = skydocked.stripe.signed(type, object);
    const changed = await skydocked.send('POST', '/v1/stripe/webhook', '', body.replace('completed', 'expired'), { 'stripe-signature': signature });
    expect([changed.status, await changed.json()]).toEqual([400, { error: 'bad_signature', message: 'The Stripe signature is not valid.' }]);
    expect((await skydocked.send('POST', '/v1/stripe/webhook', '', body)).status).toBe(400);
    expect(await ada.account()).toMatchObject({ quota: 0 });
  });

  it('follow Stripe and not the event, so late and repeated events do no harm', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    subscription.status = 'canceled';
    const old = { id: subscription.id, customer: subscription.customer, status: 'active' };
    expect(await skydocked.deliver('customer.subscription.deleted', old)).toBe(200);
    expect(await skydocked.deliver('customer.subscription.updated', old)).toBe(200);
    expect(await skydocked.deliver('customer.subscription.updated', old)).toBe(200);
    expect(await ada.account()).toMatchObject({ standing: 'ended', quota: 0 });
  });

  it('ask Stripe to send the event again when Stripe cannot be read, or when a paid price has no plan', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    subscription.price = 'price_that_nobody_configured';
    expect(await skydocked.deliver('customer.subscription.updated', subscription)).toBe(500);
    expect(await ada.account()).toMatchObject({ plan: 'pro', quota: 3 });
  });

  it('end a canceled plan also when another subscription has a price that nobody configured', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    skydocked.stripe.subscribe(subscription.customer, 'price_that_nobody_configured');
    subscription.status = 'canceled';
    expect(await skydocked.deliver('customer.subscription.deleted', subscription)).toBe(500);
    expect(await ada.account()).toMatchObject({ quota: 0 });
  });

  it('accept events that concern nobody here', async () => {
    const skydocked = await start();
    expect(await skydocked.deliver('customer.subscription.updated', { customer: 'cus_stranger' })).toBe(200);
    expect(await skydocked.deliver('customer.created', { id: 'cus_stranger' })).toBe(200);
  });
});

describe('billing pages', () => {
  it('open a checkout page for the price of the plan, and close the page that was open before', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const first = await ada.checkout('starter');
    const second = await ada.checkout('pro');
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(skydocked.stripe.customers).toHaveLength(1);
    expect(skydocked.stripe.checkouts.map(({ price, status }) => [price, status])).toEqual([['price_starter', 'expired'], ['price_pro', 'open']]);
    expect(skydocked.stripe.checkouts.map(({ methods }) => methods)).toEqual([['card'], ['card']]);
    skydocked.stripe.webhookUrl = `${skydocked.service.url}/v1/stripe/webhook`;
    for (const url of [first.body.url, `${skydocked.stripe.url}/pay/cs_unknown`]) {
      expect((await fetch(url)).status).toBe(404);
      expect(skydocked.stripe.subscriptions.size).toBe(0);
      expect(skydocked.stripe.checkouts[1]?.status).toBe('open');
      expect((await ada.account()).plan).toBeNull();
    }
    expect((await fetch(second.body.url)).status).toBe(200);
    expect((await ada.account()).plan).toBe('pro');
    expect((await fetch(second.body.url)).status).toBe(404);
    expect(skydocked.stripe.subscriptions.size).toBe(1);
  });

  it('do not sell a second plan, even when the webhook of the first one never came', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.checkout('starter');
    skydocked.stripe.pay();
    const again = await ada.checkout('pro');
    expect([again.status, again.body.error]).toEqual([409, 'already_subscribed']);
    expect(await ada.account()).toMatchObject({ plan: 'starter', quota: 1 });
  });

  it.each(['GET /v1/checkout/sessions', 'GET /v1/subscriptions', '/expire'])('do not sell a second plan when the first page is paid just before %s', async (moment) => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.checkout('starter');
    skydocked.stripe.beforeAnswer = (line) => {
      if (line.includes(moment) && skydocked.stripe.subscriptions.size === 0 && skydocked.stripe.checkouts[0]?.status === 'open') skydocked.stripe.pay();
    };
    const again = await ada.checkout('pro');
    const open = skydocked.stripe.checkouts.filter(({ status }) => status === 'open').length;
    expect(skydocked.stripe.subscriptions.size + open).toBe(1);
    expect(again.status).toBe(skydocked.stripe.subscriptions.size === 1 ? 409 : 201);
  });

  it.each(['unpaid', 'paused', 'incomplete'])('send a customer with an %s plan to the portal, because that plan comes back once it is paid', async (status) => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    (await ada.subscribe('pro')).status = status;
    const again = await ada.checkout('pro');
    expect([again.status, again.body.error]).toEqual([409, 'plan_on_hold']);
    expect(await ada.account()).toMatchObject({ plan: 'pro', standing: 'on_hold', quota: 0 });
  });

  it('open the customer portal only for a customer', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    expect((await ada.act('POST', '/v1/billing/portal')).body.error).toBe('no_billing');
    const { customer } = await ada.subscribe('starter');
    expect((await ada.act('POST', '/v1/billing/portal')).body.url).toBe(`${skydocked.stripe.url}/portal/${customer}`);
  });
});
