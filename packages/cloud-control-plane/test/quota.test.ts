import { describe, expect, it } from 'vitest';
import { start } from './harness.ts';

const statuses = ({ boxes }: { boxes: { status: string }[] }) => boxes.map(({ status }) => status);

describe('box quota', () => {
  it('needs a plan before the first box', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const refused = await ada.create();
    expect([refused.status, refused.body.error]).toEqual([402, 'no_plan']);
    expect(skydocked.provider.calls).toEqual([]);
  });

  it.each([['starter', 1], ['pro', 3], ['team', 10]] as const)('lets %s run %i boxes and refuses the next one', async (plan, quota) => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe(plan);
    for (let count = 0; count < quota; count++) expect((await ada.create()).status).toBe(202);
    const refused = await ada.create();
    expect([refused.status, refused.body.error]).toEqual([409, 'quota_reached']);
    const account = await ada.settled();
    expect(statuses(account)).toEqual(Array(quota).fill('running'));
    expect(skydocked.provider.running).toBe(quota);
  });

  it('takes the limits from the configuration', async () => {
    const skydocked = await start({ BOX_QUOTA_PRO: '2' });
    const ada = await skydocked.customer();
    await ada.subscribe('pro');
    expect(await ada.account()).toMatchObject({ quota: 2 });
  });

  it('holds when many requests arrive at once', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('pro');
    const answers = await Promise.all(Array.from({ length: 12 }, () => ada.create()));
    expect(answers.filter(({ status }) => status === 202)).toHaveLength(3);
    await ada.settled();
    expect(skydocked.provider.boxes.size).toBe(3);
  });

  it('counts a box until it is gone at the host, then frees its place', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    skydocked.provider.failing.add('destroy');
    await ada.act('DELETE', `/v1/boxes/${box?.id}`);
    expect(statuses(await ada.settled())).toEqual(['deleting']);
    expect((await ada.create()).body.error).toBe('quota_reached');
    skydocked.provider.failing.clear();
    skydocked.service.boxes.sweep();
    expect((await ada.settled()).boxes).toEqual([]);
    expect((await ada.create()).status).toBe(202);
  });
});

describe('a subscription that changes', () => {
  it('suspends every box when it is canceled, keeps the files, and starts them again after a new payment', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    await ada.create('one');
    await ada.create('two');
    await ada.settled();
    subscription.status = 'canceled';
    await skydocked.deliver('customer.subscription.deleted', subscription);
    const ended = await ada.settled();
    expect(ended).toMatchObject({ standing: 'ended', quota: 0 });
    expect(statuses(ended)).toEqual(['suspended', 'suspended']);
    expect([...skydocked.provider.boxes.values()]).toEqual(['off', 'off']);
    expect((await ada.create()).body.error).toBe('no_plan');
    expect((await ada.act('POST', `/v1/boxes/${ended.boxes[0]?.id}/restart`)).body.error).toBe('box_suspended');

    const seenWhileStarting: string[][] = [];
    skydocked.provider.before = async (call) => {
      if (call === 'start') seenWhileStarting.push(statuses(await ada.account()));
    };
    await ada.subscribe('pro');
    expect(seenWhileStarting[0]).toEqual(['restarting', 'restarting']);
    expect(statuses(await ada.settled())).toEqual(['running', 'running']);
    expect(skydocked.provider.running).toBe(2);
    expect(skydocked.provider.calls).not.toContain('destroy');
  });

  it('keeps the oldest boxes when a smaller plan does not cover all of them', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['one', 'two', 'three']) await ada.create(name);
    await ada.settled();
    subscription.price = 'price_starter';
    await skydocked.deliver('customer.subscription.updated', subscription);
    expect(statuses(await ada.settled())).toEqual(['running', 'suspended', 'suspended']);
    subscription.price = 'price_team';
    await skydocked.deliver('customer.subscription.updated', subscription);
    expect(statuses(await ada.settled())).toEqual(['running', 'running', 'running']);
  });

  it('keeps boxes running while Stripe retries a failed payment, but starts no new one', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    await ada.create();
    await ada.settled();
    subscription.status = 'past_due';
    await skydocked.deliver('invoice.payment_failed', { customer: subscription.customer });
    const account = await ada.settled();
    expect(account).toMatchObject({ standing: 'past_due', quota: 3 });
    expect(statuses(account)).toEqual(['running']);
    expect((await ada.create()).body.error).toBe('payment_due');
    expect((await ada.act('POST', `/v1/boxes/${account.boxes[0]?.id}/restart`)).status).toBe(202);
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.calls).toEqual(['create', 'stop', 'start']);
    subscription.status = 'unpaid';
    await skydocked.deliver('customer.subscription.updated', subscription);
    expect(statuses(await ada.settled())).toEqual(['suspended']);
  });

  it('says when it ends', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    subscription.cancelAt = 1_900_000_000;
    await skydocked.deliver('customer.subscription.updated', subscription);
    expect(await ada.account()).toMatchObject({ standing: 'good', quota: 3, endsAt: new Date(1_900_000_000_000).toISOString() });
  });

  it('stops a box that was still being created when the subscription ended', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    const gate = Promise.withResolvers<void>();
    skydocked.provider.before = (call) => (call === 'create' ? gate.promise : undefined);
    await ada.create();
    subscription.status = 'canceled';
    await skydocked.deliver('customer.subscription.deleted', subscription);
    gate.resolve();
    expect(statuses(await ada.settled())).toEqual(['suspended']);
    expect(skydocked.provider.running).toBe(0);
  });
});

describe('the box lifecycle', () => {
  it('tries again after the host failed, without a second box', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    skydocked.provider.failing.add('create');
    await ada.create();
    expect(statuses(await ada.settled())).toEqual(['failed']);
    skydocked.provider.failing.clear();
    skydocked.service.boxes.sweep();
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.boxes.size).toBe(1);
  });

  it('stops a suspended box later when the host refused at first', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    await ada.create();
    await ada.settled();
    skydocked.provider.failing.add('stop');
    subscription.status = 'canceled';
    await skydocked.deliver('customer.subscription.deleted', subscription);
    const [box] = (await ada.settled()).boxes;
    expect([box?.status, skydocked.provider.running]).toEqual(['suspended', 1]);
    expect((await ada.act('POST', `/v1/boxes/${box?.id}/connect`)).body.error).toBe('box_suspended');
    skydocked.provider.failing.clear();
    skydocked.service.boxes.sweep();
    await ada.settled();
    expect(skydocked.provider.running).toBe(0);
  });

  it('restarts a running box', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    expect((await ada.act('POST', `/v1/boxes/${box?.id}/restart`)).body.boxes[0]?.status).toBe('restarting');
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.calls).toEqual(['create', 'stop', 'start']);
  });

  it('deletes a box that the user gave up on while it was being created', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    const gate = Promise.withResolvers<void>();
    skydocked.provider.before = (call) => (call === 'create' ? gate.promise : undefined);
    const { body } = await ada.create();
    await ada.act('DELETE', `/v1/boxes/${body.boxes[0]?.id}`);
    gate.resolve();
    expect((await ada.settled()).boxes).toEqual([]);
    expect(skydocked.provider.boxes.size).toBe(0);
  });

  it('restarts a box for real when the host failed in the middle', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    skydocked.provider.failing.add('stop');
    await ada.act('POST', `/v1/boxes/${box?.id}/restart`);
    expect(statuses(await ada.settled())).toEqual(['restarting']);
    skydocked.provider.failing.clear();
    skydocked.service.boxes.sweep();
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.calls).toEqual(['create', 'stop', 'stop', 'start']);
  });

  it('keeps the next box off until the host has deleted the one before it', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['one', 'two']) await ada.create(name);
    subscription.price = 'price_starter';
    await skydocked.deliver('customer.subscription.updated', subscription);
    const [oldest] = (await ada.settled()).boxes;
    skydocked.provider.failing.add('destroy');
    await ada.act('DELETE', `/v1/boxes/${oldest?.id}`);
    expect(statuses(await ada.settled())).toEqual(['deleting', 'suspended']);
    expect(skydocked.provider.running).toBe(1);
    skydocked.provider.failing.clear();
    skydocked.service.boxes.sweep();
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.running).toBe(1);
  });

  it('starts no box while one that the plan does not cover refuses to stop', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['a', 'b', 'c']) await ada.create(name);
    const [a, b, c] = (await ada.settled()).boxes;
    skydocked.provider.before = (call, id) => {
      if (call === 'stop' && id === c?.id) throw new Error('the host refuses');
    };
    subscription.price = 'price_starter';
    await skydocked.deliver('customer.subscription.updated', subscription);
    await ada.settled();
    await ada.act('DELETE', `/v1/boxes/${a?.id}`);
    await ada.settled();
    expect([...skydocked.provider.boxes]).toEqual([[b?.id, 'off'], [c?.id, 'on']]);
    skydocked.provider.before = () => {};
    skydocked.service.boxes.sweep();
    await ada.settled();
    expect([...skydocked.provider.boxes]).toEqual([[b?.id, 'on'], [c?.id, 'off']]);
  });

  it('does not start a box again when the plan ends in the middle of a restart', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    skydocked.provider.before = async (call) => {
      if (call !== 'stop' || subscription.status === 'canceled') return;
      subscription.status = 'canceled';
      await skydocked.deliver('customer.subscription.deleted', subscription);
    };
    await ada.act('POST', `/v1/boxes/${box?.id}/restart`);
    expect(statuses(await ada.settled())).toEqual(['suspended']);
    expect(skydocked.provider.calls).not.toContain('start');
  });

  it('does not start a box again when the plan ends in the middle of a restart and the event is late', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    skydocked.provider.before = (call) => {
      if (call === 'stop') subscription.status = 'canceled';
    };
    await ada.act('POST', `/v1/boxes/${box?.id}/restart`);
    expect(await ada.settled()).toMatchObject({ standing: 'ended', boxes: [{ status: 'suspended' }] });
    expect(skydocked.provider.calls).not.toContain('start');
  });

  it('stops the newer box before it starts the restarted one, when the plan gets smaller in between', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['one', 'two']) await ada.create(name);
    const [oldest, newest] = (await ada.settled()).boxes;
    skydocked.provider.before = async (call, id) => {
      if (call !== 'stop') return;
      if (id === newest?.id) throw new Error('the host refuses');
      subscription.price = 'price_starter';
      await skydocked.deliver('customer.subscription.updated', subscription);
    };
    await ada.act('POST', `/v1/boxes/${oldest?.id}/restart`);
    await ada.settled();
    expect([...skydocked.provider.boxes]).toEqual([[oldest?.id, 'off'], [newest?.id, 'on']]);
    skydocked.provider.before = () => {};
    skydocked.service.boxes.sweep();
    await ada.settled();
    expect([...skydocked.provider.boxes]).toEqual([[oldest?.id, 'on'], [newest?.id, 'off']]);
  });

  it('keeps the covered box on when a restart is asked for while another box refuses to stop', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['one', 'two']) await ada.create(name);
    const [oldest] = (await ada.settled()).boxes;
    skydocked.provider.failing.add('stop');
    subscription.price = 'price_starter';
    await skydocked.deliver('customer.subscription.updated', subscription);
    await ada.settled();
    expect((await ada.act('POST', `/v1/boxes/${oldest?.id}/restart`)).body.error).toBe('box_busy');
    expect(statuses(await ada.settled())).toEqual(['running', 'suspended']);
    skydocked.provider.failing.clear();
    skydocked.service.boxes.sweep();
    await ada.settled();
    expect([...skydocked.provider.boxes.values()]).toEqual(['on', 'off']);
    expect((await ada.act('POST', `/v1/boxes/${oldest?.id}/restart`)).status).toBe(202);
  });

  it('leaves the covered box on when the plan gets smaller before a waiting restart had its turn', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['one', 'two']) await ada.create(name);
    const [oldest, newer] = (await ada.settled()).boxes;
    const gate = Promise.withResolvers<void>();
    skydocked.provider.before = (call) => (call === 'create' ? gate.promise : undefined);
    skydocked.provider.failing.add('stop');
    await ada.create('three');
    expect((await ada.act('POST', `/v1/boxes/${oldest?.id}/restart`)).status).toBe(202);
    subscription.price = 'price_starter';
    await skydocked.deliver('customer.subscription.updated', subscription);
    skydocked.provider.before = (call, id) => {
      if (call === 'stop' && id === oldest?.id) throw new Error('the covered box must stay on');
    };
    skydocked.provider.calls.length = 0;
    gate.resolve();
    await ada.settled();
    expect([skydocked.provider.boxes.get(oldest?.id ?? ''), skydocked.provider.boxes.get(newer?.id ?? '')]).toEqual(['on', 'on']);
    expect(skydocked.provider.calls).toEqual(['stop', 'stop']);
  });

  it('keeps a queued restart online if Stripe goes down before the stop', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('pro');
    await ada.create('one');
    const [first] = (await ada.settled()).boxes;
    const creating = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    skydocked.provider.before = (call) => {
      if (call === 'create') {
        creating.resolve();
        return gate.promise;
      }
    };
    try {
      await ada.create('two');
      await creating.promise;
      expect((await ada.act('POST', `/v1/boxes/${first?.id}/restart`)).status).toBe(202);
      skydocked.stripe.beforeAnswer = () => { throw new Error('Stripe is down'); };
    } finally {
      gate.resolve();
    }
    await ada.settled();
    expect(skydocked.provider.calls).toEqual(['create', 'create']);
    expect(skydocked.provider.running).toBe(2);
    skydocked.stripe.beforeAnswer = () => {};
    skydocked.service.boxes.sweep();
    expect(statuses(await ada.settled())).toEqual(['running', 'running']);
    expect(skydocked.provider.calls).toEqual(['create', 'create', 'stop', 'start']);
  });

  it('keeps boxes running but starts none for a price that no plan has', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    await ada.create('one');
    const [box] = (await ada.settled()).boxes;
    skydocked.provider.calls.length = 0;
    subscription.price = 'price_that_nobody_configured';
    expect((await ada.create('two')).status).toBe(500);
    expect((await ada.act('POST', `/v1/boxes/${box?.id}/restart`)).status).toBe(500);
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.calls).toEqual([]);
  });

  it('starts nothing from memory while Stripe does not answer, and stops nothing for a restart', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('pro');
    await ada.create('one');
    const [running] = (await ada.settled()).boxes;
    skydocked.provider.failing.add('create');
    await ada.create('two');
    await ada.settled();
    skydocked.provider.failing.clear();
    skydocked.provider.calls.length = 0;
    skydocked.stripe.beforeAnswer = () => {
      throw new Error('Stripe is down');
    };
    await skydocked.service.refresh();
    expect((await ada.act('POST', `/v1/boxes/${running?.id}/restart`)).status).toBe(500);
    expect(statuses(await ada.settled())).toEqual(['running', 'failed']);
    expect(skydocked.provider.calls).toEqual([]);
    skydocked.stripe.beforeAnswer = () => {};
    skydocked.service.boxes.sweep();
    expect(statuses(await ada.settled())).toEqual(['running', 'running']);
  });

  it('creates no box for a plan that ended without an event', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    (await ada.subscribe('pro')).status = 'canceled';
    expect((await ada.create()).body.error).toBe('no_plan');
    expect(skydocked.provider.calls).toEqual([]);
  });

  it('creates no box while a payment is due, also not on a second try', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    skydocked.provider.failing.add('create');
    await ada.create();
    await ada.settled();
    skydocked.provider.failing.clear();
    subscription.status = 'past_due';
    await skydocked.deliver('invoice.payment_failed', { customer: subscription.customer });
    const [failed] = (await ada.settled()).boxes;
    const retry = await ada.act('POST', `/v1/boxes/${failed?.id}/restart`);
    expect([retry.status, retry.body.error]).toEqual([402, 'payment_due']);
    expect(failed).toMatchObject({ status: 'failed', paymentDue: true });
    expect((await ada.settled()).boxes).toEqual([failed]);
    expect([skydocked.provider.calls, skydocked.provider.running]).toEqual([['create'], 0]);
    subscription.status = 'active';
    await skydocked.deliver('customer.subscription.updated', subscription);
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.calls).toEqual(['create', 'create']);
  });

  it('still retries a failed start of a provisioned box while payment is due', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    subscription.status = 'past_due';
    await skydocked.deliver('invoice.payment_failed', { customer: subscription.customer });
    skydocked.provider.failing.add('start');
    const restart = () => ada.act('POST', `/v1/boxes/${box?.id}/restart`);
    expect((await restart()).status).toBe(202);
    const [failed] = (await ada.settled()).boxes;
    expect(failed?.status).toBe('failed');
    expect(failed).not.toHaveProperty('paymentDue');
    skydocked.provider.failing.clear();
    expect((await restart()).status).toBe(202);
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.calls).toEqual(['create', 'stop', 'start', 'stop', 'start']);
  });

  it('starts a box again when the host stopped it and the answer got lost', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    skydocked.provider.failing.add('stop');
    subscription.status = 'canceled';
    await skydocked.deliver('customer.subscription.deleted', subscription);
    await ada.settled();
    skydocked.provider.boxes.set(box?.id ?? '', 'off');
    await ada.subscribe('starter');
    expect(statuses(await ada.settled())).toEqual(['running']);
    expect(skydocked.provider.running).toBe(1);
  });

  it('asks the host once more, and not five times, when the sweep comes round during a slow call', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    const gate = Promise.withResolvers<void>();
    skydocked.provider.before = () => gate.promise;
    skydocked.provider.failing.add('create');
    await ada.create();
    for (let round = 0; round < 5; round++) skydocked.service.boxes.sweep();
    gate.resolve();
    await ada.settled();
    expect(skydocked.provider.calls).toEqual(['create', 'create']);
  });
});

describe('the hourly check', () => {
  it('finds a cancellation whose event never came', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    await ada.create();
    await ada.settled();
    subscription.status = 'canceled';
    await skydocked.service.refresh();
    expect(await ada.settled()).toMatchObject({ standing: 'ended', boxes: [{ status: 'suspended' }] });
    expect(skydocked.provider.running).toBe(0);
  });

  it('corrects boxes that the host stopped or started on its own', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const subscription = await ada.subscribe('pro');
    for (const name of ['one', 'two']) await ada.create(name);
    subscription.price = 'price_starter';
    await skydocked.deliver('customer.subscription.updated', subscription);
    const [first, second] = (await ada.settled()).boxes;
    skydocked.provider.boxes.set(first?.id ?? '', 'off').set(second?.id ?? '', 'on');
    await skydocked.service.refresh();
    await ada.settled();
    expect([...skydocked.provider.boxes.values()]).toEqual(['on', 'off']);
  });
});

describe('limits', () => {
  it('stop an account that creates and deletes boxes all day', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    for (let round = 0; round < 30; round++) {
      const { body } = await ada.create();
      await ada.act('DELETE', `/v1/boxes/${body.boxes[0]?.id}`);
      await ada.settled();
    }
    expect((await ada.create()).body.error).toBe('too_many_requests');
  });
});
