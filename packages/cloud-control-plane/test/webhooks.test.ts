import { describe, expect, it } from 'vitest';
import { start } from './harness.ts';

describe('Stripe webhooks', () => {
  it('accept an event that Stripe signed, and give the customer the plan', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    expect(await ada.account()).toMatchObject({ plan: null, standing: 'none', quota: 0 });
    await ada.checkout('pro');
    const { customer } = orbit.stripe.pay();
    expect(await orbit.deliver('checkout.session.completed', { customer })).toBe(200);
    expect(await ada.account()).toMatchObject({ plan: 'pro', standing: 'good', quota: 3 });
  });

  it('refuse an event with a wrong, old, changed or missing signature, and change nothing', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    await ada.checkout('team');
    const object = { customer: orbit.stripe.pay().customer };
    const type = 'checkout.session.completed';
    expect(await orbit.deliver(type, object, { secret: 'whsec_of_someone_else' })).toBe(400);
    expect(await orbit.deliver(type, object, { at: Math.floor(Date.now() / 1000) - 3_600 })).toBe(400);
    const { body, signature } = orbit.stripe.signed(type, object);
    const changed = await orbit.send('POST', '/v1/stripe/webhook', '', body.replace('completed', 'expired'), { 'stripe-signature': signature });
    expect([changed.status, await changed.json()]).toEqual([400, { error: 'bad_signature', message: 'The Stripe signature is not valid.' }]);
    expect((await orbit.send('POST', '/v1/stripe/webhook', '', body)).status).toBe(400);
    expect(await ada.account()).toMatchObject({ quota: 0 });
  });

  it('follow Stripe and not the event, so late and repeated events do no harm', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    const subscription = await ada.subscribe('pro');
    subscription.status = 'canceled';
    const old = { id: subscription.id, customer: subscription.customer, status: 'active' };
    expect(await orbit.deliver('customer.subscription.deleted', old)).toBe(200);
    expect(await orbit.deliver('customer.subscription.updated', old)).toBe(200);
    expect(await orbit.deliver('customer.subscription.updated', old)).toBe(200);
    expect(await ada.account()).toMatchObject({ standing: 'ended', quota: 0 });
  });

  it('ask Stripe to send the event again when Stripe cannot be read, or when a paid price has no plan', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    const subscription = await ada.subscribe('pro');
    subscription.price = 'price_that_nobody_configured';
    expect(await orbit.deliver('customer.subscription.updated', subscription)).toBe(500);
    expect(await ada.account()).toMatchObject({ plan: 'pro', quota: 3 });
  });

  it('end a canceled plan also when another subscription has a price that nobody configured', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    const subscription = await ada.subscribe('pro');
    orbit.stripe.subscribe(subscription.customer, 'price_that_nobody_configured');
    subscription.status = 'canceled';
    expect(await orbit.deliver('customer.subscription.deleted', subscription)).toBe(500);
    expect(await ada.account()).toMatchObject({ quota: 0 });
  });

  it('accept events that concern nobody here', async () => {
    const orbit = await start();
    expect(await orbit.deliver('customer.subscription.updated', { customer: 'cus_stranger' })).toBe(200);
    expect(await orbit.deliver('customer.created', { id: 'cus_stranger' })).toBe(200);
  });
});

describe('billing pages', () => {
  it('open a checkout page for the price of the plan, and close the page that was open before', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    const first = await ada.checkout('starter');
    const second = await ada.checkout('pro');
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(orbit.stripe.customers).toHaveLength(1);
    expect(orbit.stripe.checkouts.map(({ price, status }) => [price, status])).toEqual([['price_starter', 'expired'], ['price_pro', 'open']]);
    expect(orbit.stripe.checkouts.map(({ methods }) => methods)).toEqual([['card'], ['card']]);
    orbit.stripe.webhookUrl = `${orbit.service.url}/v1/stripe/webhook`;
    for (const url of [first.body.url, `${orbit.stripe.url}/pay/cs_unknown`]) {
      expect((await fetch(url)).status).toBe(404);
      expect(orbit.stripe.subscriptions.size).toBe(0);
      expect(orbit.stripe.checkouts[1]?.status).toBe('open');
      expect((await ada.account()).plan).toBeNull();
    }
    expect((await fetch(second.body.url)).status).toBe(200);
    expect((await ada.account()).plan).toBe('pro');
    expect((await fetch(second.body.url)).status).toBe(404);
    expect(orbit.stripe.subscriptions.size).toBe(1);
  });

  it('do not sell a second plan, even when the webhook of the first one never came', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    await ada.checkout('starter');
    orbit.stripe.pay();
    const again = await ada.checkout('pro');
    expect([again.status, again.body.error]).toEqual([409, 'already_subscribed']);
    expect(await ada.account()).toMatchObject({ plan: 'starter', quota: 1 });
  });

  it.each(['GET /v1/checkout/sessions', 'GET /v1/subscriptions', '/expire'])('do not sell a second plan when the first page is paid just before %s', async (moment) => {
    const orbit = await start();
    const ada = await orbit.customer();
    await ada.checkout('starter');
    orbit.stripe.beforeAnswer = (line) => {
      if (line.includes(moment) && orbit.stripe.subscriptions.size === 0 && orbit.stripe.checkouts[0]?.status === 'open') orbit.stripe.pay();
    };
    const again = await ada.checkout('pro');
    const open = orbit.stripe.checkouts.filter(({ status }) => status === 'open').length;
    expect(orbit.stripe.subscriptions.size + open).toBe(1);
    expect(again.status).toBe(orbit.stripe.subscriptions.size === 1 ? 409 : 201);
  });

  it.each(['unpaid', 'paused', 'incomplete'])('send a customer with an %s plan to the portal, because that plan comes back once it is paid', async (status) => {
    const orbit = await start();
    const ada = await orbit.customer();
    (await ada.subscribe('pro')).status = status;
    const again = await ada.checkout('pro');
    expect([again.status, again.body.error]).toEqual([409, 'plan_on_hold']);
    expect(await ada.account()).toMatchObject({ plan: 'pro', standing: 'on_hold', quota: 0 });
  });

  it('open the customer portal only for a customer', async () => {
    const orbit = await start();
    const ada = await orbit.customer();
    expect((await ada.act('POST', '/v1/billing/portal')).body.error).toBe('no_billing');
    const { customer } = await ada.subscribe('starter');
    expect((await ada.act('POST', '/v1/billing/portal')).body.url).toBe(`${orbit.stripe.url}/portal/${customer}`);
  });
});
