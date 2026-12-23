import { createStore } from "../../lib/store";
import type { Cli, Login, LoginMethod, Overview, ProviderService } from "./types";

interface Providers {
  readonly overview: Overview | null;
  readonly checking: boolean;
  readonly trouble: string | null;
}

const isPending = (login: Login | null) => login?.state === "pending";

export const waitingLogins = (overview: Overview | null): readonly Cli[] =>
  overview?.cli.filter(({ login }) => isPending(login)).map(({ provider }) => provider) ?? [];

const withLogin = (overview: Overview, provider: Cli, login: Login | null): Overview => ({
  ...overview,
  cli: overview.cli.map((cli) => (cli.provider === provider ? { ...cli, login } : cli)),
});

export function createProviders(service: ProviderService, troubleOf: (error: unknown) => string) {
  const store = createStore<Providers>({ overview: null, checking: false, trouble: null });
  let loading: Promise<void> | null = null;
  /* An overview takes seconds, so a sign-in can change after agentd answered. The newer login must win. */
  let changed = new Map<Cli, Login | null>();

  const keep = (provider: Cli, login: Login | null) => {
    changed.set(provider, login);
    const { overview } = store.get();
    if (overview) store.set({ overview: withLogin(overview, provider, login) });
  };

  async function read() {
    changed = new Map();
    store.set({ checking: true });
    try {
      const answer = await service.providerOverview();
      store.set({
        overview: [...changed].reduce((overview, [provider, login]) => withLogin(overview, provider, login), answer),
        checking: false,
        trouble: null,
      });
    } catch (error) {
      store.set({ checking: false, trouble: troubleOf(error) });
    }
  }

  function load() {
    loading ??= read().finally(() => {
      loading = null;
    });
    return loading;
  }

  /** A sign-in changes what the CLI reports, so an overview that was already on its way is out of date. */
  async function settle(provider: Cli, login: Login | null) {
    keep(provider, login);
    if (login?.state !== "completed") return;
    await loading;
    await load();
  }

  return {
    ...store,
    load,
    start: async (provider: Cli, method: LoginMethod) => settle(provider, await service.startLogin(provider, method)),
    submit: async (provider: Cli, code: string) => settle(provider, await service.submitLoginCode(provider, code)),
    cancel: async (provider: Cli) => settle(provider, await service.cancelLogin(provider)),
    async poll() {
      try {
        await Promise.all(
          waitingLogins(store.get().overview).map(async (provider) => settle(provider, await service.loginStatus(provider))),
        );
      } catch (error) {
        store.set({ trouble: troubleOf(error) });
      }
    },
  };
}
