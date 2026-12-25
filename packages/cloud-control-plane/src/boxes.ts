import type { ConnectToken, ConnectTokens } from './connect-token.ts';
import { ApiError, log, nameOf } from './errors.ts';
import { entitlementOf, type Entitlement, type Plans } from './plans.ts';
import type { BoxProvider } from './provider.ts';
import { Queues } from './queue.ts';
import type { Box, BoxStatus, Store } from './store.ts';

type Step = 'create' | 'start' | 'restart' | 'stop' | 'destroy';

interface Placed {
  readonly box: Box;
  readonly allowed: boolean;
  readonly mayCreate: boolean;
}

export interface BoxView {
  readonly id: string;
  readonly name: string;
  readonly status: BoxStatus;
  readonly createdAt: string;
}

export function stepFor({ box: { status, url }, allowed, mayCreate }: Placed): Step | null {
  if (status === 'deleting') return 'destroy';
  if (!allowed) return status === 'suspended' ? null : 'stop';
  if (status === 'running') return null;
  if (url === null) return mayCreate ? 'create' : null;
  return status === 'restarting' ? 'restart' : 'start';
}

function stepToRepeat({ box: { status } }: Placed): Step | null {
  if (status === 'running') return 'start';
  return status === 'suspended' ? 'stop' : null;
}

function shownStatus({ box: { status }, allowed }: Placed): BoxStatus {
  if (status === 'deleting') return status;
  if (!allowed) return 'suspended';
  return status === 'suspended' || status === 'stopping' ? 'restarting' : status;
}

interface BoxesOptions {
  readonly store: Store;
  readonly plans: Plans;
  readonly provider: BoxProvider;
  readonly tokens: ConnectTokens;
  /** Reads the plan of the account from Stripe again. */
  readonly confirm: (accountId: string) => Promise<void>;
}

export class Boxes {
  readonly #options: BoxesOptions;
  readonly #queues = new Queues();
  readonly #waiting = new Map<string, { audit: boolean }>();

  constructor(options: BoxesOptions) {
    this.#options = options;
  }

  entitlement(accountId: string): Entitlement {
    const { store, plans } = this.#options;
    return entitlementOf(store.subscriptions(accountId), plans);
  }

  #placed(accountId: string): Placed[] {
    const { quota, standing } = this.entitlement(accountId);
    // A box keeps its place until the host has deleted it, or the next box would start beside it.
    return this.#options.store.boxes(accountId).map((box, place) => ({ box, allowed: place < quota, mayCreate: standing === 'good' }));
  }

  #find(accountId: string, id: string): Placed {
    const placed = this.#placed(accountId).find(({ box }) => box.id === id && box.status !== 'deleting');
    if (!placed) throw new ApiError(404, 'no_such_box', 'There is no such box.');
    return placed;
  }

  #findAllowed(accountId: string, id: string): Box {
    const { box, allowed } = this.#find(accountId, id);
    if (!allowed) throw new ApiError(402, 'box_suspended', 'Your plan does not cover this box now. Its files are kept.');
    return box;
  }

  list(accountId: string): BoxView[] {
    return this.#placed(accountId).map((placed) => ({
      id: placed.box.id,
      name: placed.box.name,
      status: shownStatus(placed),
      createdAt: new Date(placed.box.createdAt).toISOString(),
    }));
  }

  create(accountId: string, name: string): void {
    const { standing, quota } = this.entitlement(accountId);
    if (standing === 'past_due') throw new ApiError(402, 'payment_due', 'Your last payment failed. Update it under Manage billing, then create the box.');
    if (quota === 0) throw new ApiError(402, 'no_plan', 'Choose a plan before you create a box.');
    if (!this.#options.store.addBoxWithin(quota, accountId, name)) {
      throw new ApiError(409, 'quota_reached', `Your plan includes ${quota} ${quota === 1 ? 'box' : 'boxes'}. Delete one or change your plan.`);
    }
    this.poke(accountId);
  }

  restart(accountId: string, id: string): void {
    const { status } = this.#findAllowed(accountId, id);
    if (status !== 'running' && status !== 'failed') throw new ApiError(409, 'box_busy', 'The box is still changing. Try again when it is ready.');
    if (this.#isOver(accountId)) throw new ApiError(409, 'box_busy', 'Another box is still stopping. Try again when it is off.');
    this.#options.store.setBox(id, 'restarting');
    this.poke(accountId);
  }

  remove(accountId: string, id: string): void {
    this.#find(accountId, id);
    this.#options.store.setBox(id, 'deleting');
    this.poke(accountId);
  }

  async connect(accountId: string, id: string): Promise<ConnectToken & { url: string }> {
    const { status, url } = this.#findAllowed(accountId, id);
    if (status !== 'running' || url === null) throw new ApiError(409, 'box_not_ready', 'The box is not ready yet.');
    return { url, ...(await this.#options.tokens.sign(accountId, id)) };
  }

  poke(accountId: string, audit = false): void {
    const waiting = this.#waiting.get(accountId);
    if (waiting) {
      waiting.audit ||= audit;
      return;
    }
    const next = { audit };
    this.#waiting.set(accountId, next);
    const work = () => {
      this.#waiting.delete(accountId);
      return this.#converge(accountId, next.audit);
    };
    void this.#queues.run(accountId, work).catch((error: unknown) => log('converge_failed', { account: accountId, error: nameOf(error) }));
  }

  /** Repeats the last step of every settled box, because a host can stop or start a box on its own. */
  audit(): void {
    for (const accountId of this.#options.store.accountsWithBoxes()) this.poke(accountId, true);
  }

  sweep(): void {
    for (const accountId of this.#options.store.accountsWithBoxes()) {
      if (this.#placed(accountId).some((placed) => stepFor(placed) !== null)) this.poke(accountId);
    }
  }

  idle(): Promise<void> {
    return this.#queues.idle();
  }

  async #converge(accountId: string, audit: boolean): Promise<void> {
    const wanted = (steps: readonly Step[]) =>
      this.#placed(accountId).flatMap((placed) => {
        const step = stepFor(placed) ?? (audit ? stepToRepeat(placed) : null);
        return step !== null && steps.includes(step) ? [{ step, box: placed.box }] : [];
      });
    const run = (steps: readonly Step[]) => Promise.all(wanted(steps).map(({ step, box }) => this.#take(step, box)));
    await run(['stop', 'destroy']);
    if (!this.#isOver(accountId)) await run(['restart']);
    const on: readonly Step[] = ['create', 'start'];
    if (wanted(on).length === 0) return;
    // The plan can have ended while a box took minutes to stop, and the event of that can be late or lost.
    await this.#options.confirm(accountId);
    if (!this.#isOver(accountId)) await run(on);
  }

  /** A box that refuses to stop still costs money, so no other box may start beside it. */
  #isOver(accountId: string): boolean {
    return this.#placed(accountId).some(({ box, allowed }) => !allowed && box.status !== 'suspended');
  }

  async #take(step: Step, box: Box): Promise<void> {
    const { id, status } = box;
    const { store, provider } = this.#options;
    try {
      switch (step) {
        case 'create': {
          const { url } = await provider.createBox(id);
          store.settleBox(id, status, 'running', url);
          break;
        }
        case 'start':
          await provider.startBox(id);
          store.settleBox(id, status, 'running');
          break;
        case 'restart':
          await provider.stopBox(id);
          store.settleBox(id, status, 'suspended');
          break;
        case 'stop':
          // The host may stop the box and lose the answer, so from here on the box no longer counts as running.
          store.settleBox(id, status, 'stopping');
          await provider.stopBox(id);
          store.settleBox(id, 'stopping', 'suspended');
          break;
        case 'destroy':
          await provider.destroyBox(id, { server: box.server, remember: (server) => store.setServer(id, server) });
          store.removeBox(id);
          break;
      }
      log('box_step', { box: id, step });
    } catch (error) {
      log('box_step_failed', { box: id, step, error: error instanceof Error ? error.message : nameOf(error) });
      if (step === 'create' || step === 'start') store.settleBox(id, status, 'failed');
    }
  }
}
