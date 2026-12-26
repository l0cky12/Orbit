export const PLAN_IDS = ['starter', 'pro', 'team'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  readonly boxes: number;
  readonly priceIds: readonly [string, ...string[]];
}

export type Plans = readonly Plan[];

export interface Subscription {
  readonly id: string;
  readonly plan: PlanId | null;
  readonly status: string;
  readonly endsAt: number | null;
}

export type Standing = 'none' | 'good' | 'past_due' | 'on_hold' | 'ended';

export interface Entitlement {
  readonly plan: Plan | null;
  readonly standing: Standing;
  readonly quota: number;
  readonly endsAt: number | null;
}

const STANDINGS: Readonly<Record<string, Standing>> = {
  trialing: 'good',
  active: 'good',
  past_due: 'past_due',
  unpaid: 'on_hold',
  canceled: 'ended',
  paused: 'on_hold',
  incomplete: 'on_hold',
};

export const standingOf = ({ status }: Pick<Subscription, 'status'>): Standing => STANDINGS[status] ?? 'none';

const RANK: Readonly<Record<Standing, number>> = { good: 4, past_due: 3, on_hold: 2, ended: 1, none: 0 };

export const isLive = (standing: Standing) => standing === 'good' || standing === 'past_due';

export function entitlementOf(subscriptions: readonly Subscription[], plans: Plans): Entitlement {
  const options = subscriptions.map((subscription): Entitlement => {
    const standing = standingOf(subscription);
    const live = isLive(standing);
    const plan = plans.find(({ id }) => id === subscription.plan) ?? null;
    return { plan, standing, quota: live ? (plan?.boxes ?? 0) : 0, endsAt: live ? subscription.endsAt : null };
  });
  const [best] = options.sort((a, b) => b.quota - a.quota || RANK[b.standing] - RANK[a.standing]);
  return best ?? { plan: null, standing: 'none', quota: 0, endsAt: null };
}
