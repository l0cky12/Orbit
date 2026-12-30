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
  /** Only on the private box that Skydocked itself keeps for the account. */
  readonly isHome?: true;
  /** A failed creation cannot be retried until the account has paid. */
  readonly paymentDue?: true;
}

const HOME_NAME = 'Skydocked Home';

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

function paymentDue({ box, allowed, mayCreate }: Placed): boolean {
  return allowed && box.status === 'failed' && box.url === null && !mayCreate;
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

  #findAllowed(accountId: string, id: string): Placed {
    const placed = this.#find(accountId, id);
    if (!placed.allowed) throw new ApiError(402, 'box_suspended', 'Your plan does not cover this box now. Its files are kept.');
    return placed;
  }

  list(accountId: string): BoxView[] {
    return this.#placed(accountId).map((placed) => ({
      id: placed.box.id,
      name: placed.box.name,
      status: shownStatus(placed),
      createdAt: new Date(placed.box.createdAt).toISOString(),
      ...(placed.box.home && { isHome: true as const }),
      ...(paymentDue(placed) && { paymentDue: true as const }),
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

  /**
   * Makes sure the account has its one private Home box, and starts building it when it is new.
   * It does not wait for the host. A plan that stopped paying keeps the box it has, but gets no new one.
   */
  async ensureHome(accountId: string): Promise<void> {
    if (this.#keepHome(accountId)) return;
    // Stripe has the last word, and the other request that asked at the same time may have made the box meanwhile.
    await this.#options.confirm(accountId);
    if (this.#keepHome(accountId)) return;
    const { standing, quota } = this.entitlement(accountId);
    if (standing === 'past_due') throw new ApiError(402, 'payment_due', 'Your last payment failed. Update it under Manage billing, then set up your Skydocked home.');
    if (quota === 0) throw new ApiError(402, 'no_plan', 'Choose a plan before you set up your Skydocked home.');
    if (!this.#options.store.addHomeWithin(quota, accountId, HOME_NAME)) {
      throw new ApiError(409, 'quota_reached', `Your plan includes ${quota} ${quota === 1 ? 'box' : 'boxes'}, and they are all in use. Your Skydocked home needs one of them. Delete a box or change your plan.`);
    }
    this.poke(accountId);
  }

  /** The address of the Home box, once it runs and the plan covers it. */
  home(accountId: string): { id: string; url: string } {
    const placed = this.#placed(accountId).find(({ box }) => box.home);
    if (!placed) throw new ApiError(404, 'no_home', 'This account has no Skydocked home yet.');
    const { box, allowed } = placed;
    if (box.status === 'deleting') throw new ApiError(409, 'home_unavailable', 'Your Skydocked home is not available.');
    if (!allowed) throw new ApiError(402, 'box_suspended', 'Your plan does not cover your Skydocked home now. Its files are kept.');
    if (box.status === 'failed') throw new ApiError(503, 'home_failed', 'Your Skydocked home did not start. Skydocked Cloud will try again.');
    if (box.status !== 'running' || box.url === null) throw new ApiError(503, 'home_starting', 'Your Skydocked home is starting. Try again in a minute.');
    return { id: box.id, url: box.url };
  }

  /** True when the Home box exists. Throws when it exists but the plan does not cover it, also while a payment is due. */
  #keepHome(accountId: string): boolean {
    const placed = this.#placed(accountId).find(({ box }) => box.home);
    if (!placed) return false;
    if (placed.box.status === 'deleting') throw new ApiError(409, 'home_unavailable', 'Your Skydocked home is not available.');
    if (!placed.allowed) throw new ApiError(402, 'box_suspended', 'Your plan does not cover your Skydocked home now. Its files are kept.');
    this.poke(accountId);
    return true;
  }

  restart(accountId: string, id: string): void {
    const placed = this.#findAllowed(accountId, id);
    if (paymentDue(placed)) throw new ApiError(402, 'payment_due', 'Your last payment failed. Update it under Manage billing before retrying this box.');
    const { status } = placed.box;
    if (status !== 'running' && status !== 'failed') throw new ApiError(409, 'box_busy', 'The box is still changing. Try again when it is ready.');
    if (this.#isOver(accountId)) throw new ApiError(409, 'box_busy', 'Another box is still stopping. Try again when it is off.');
    this.#options.store.setBox(id, 'restarting');
    this.poke(accountId);
  }

  remove(accountId: string, id: string): void {
    if (this.#find(accountId, id).box.home) {
      throw new ApiError(409, 'home_box', 'This box is your always-on Skydocked home and holds your shared history. It cannot be deleted here.');
    }
    this.#options.store.setBox(id, 'deleting');
    this.poke(accountId);
  }

  async connect(accountId: string, id: string): Promise<ConnectToken & { url: string }> {
    if (this.#find(accountId, id).box.home) throw new ApiError(403, 'home_box', 'This box is your private Skydocked home. It cannot be opened from a browser.');
    const { status, url } = this.#findAllowed(accountId, id).box;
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
    if (wanted(['restart']).length > 0 && !this.#isOver(accountId)) {
      // The request may have waited behind a slow host call. Recheck before taking a working box offline.
      await this.#options.confirm(accountId);
      if (!this.#isOver(accountId)) await run(['restart']);
    }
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
          const { url } = await provider.createBox(id, box.home ? box.accountId : undefined);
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
