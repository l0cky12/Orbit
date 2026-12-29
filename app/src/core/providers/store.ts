import { createStore } from "../../lib/store";
import { isUsable } from "./catalog";
import type { ApiProvider, Cli, CliStatus, Install, Login, LoginMethod, Overview, ProviderService } from "./types";

interface Providers {
  readonly overview: Overview | null;
  readonly checking: boolean;
  readonly trouble: string | null;
}

const waiting = (overview: Overview | null, runOf: (cli: CliStatus) => Login | Install | null): readonly Cli[] =>
  overview?.cli.filter((cli) => runOf(cli)?.state === "pending").map(({ provider }) => provider) ?? [];

const waitingLogins = (overview: Overview | null) => waiting(overview, ({ login }) => login);
const waitingInstalls = (overview: Overview | null) => waiting(overview, ({ install }) => install?.run ?? null);

export const isWaiting = (overview: Overview | null) => waitingLogins(overview).length + waitingInstalls(overview).length > 0;

const withCli = (overview: Overview, provider: Cli, change: (cli: CliStatus) => CliStatus): Overview => ({
  ...overview,
  cli: overview.cli.map((cli) => (cli.provider === provider ? change(cli) : cli)),
});

const cliOf = (overview: Overview | null, provider: Cli) => overview?.cli.find((cli) => cli.provider === provider);

const withKey = (overview: Overview, changed: ApiProvider): Overview => ({
  ...overview,
  api: (overview.api ?? []).map((each) => (each.provider === changed.provider ? changed : each)),
});

export function createProviders(service: ProviderService, troubleOf: (error: unknown) => string) {
  const store = createStore<Providers>({ overview: null, checking: false, trouble: null });
  let loading: Promise<void> | null = null;
  /* An overview takes seconds, so a sign-in or a key can change after agentd answered. What was seen since the request began wins. */
  let changes: ((overview: Overview) => Overview)[] = [];

  const keep = (change: (overview: Overview) => Overview) => {
    changes.push(change);
    const { overview } = store.get();
    if (overview) show(change(overview));
  };

  /* An install can end in an overview as well as in a poll, so every way in passes here. */
  function show(overview: Overview) {
    const installed = waitingInstalls(store.get().overview).filter((provider) => cliOf(overview, provider)?.install?.run?.state === "completed");
    store.set({ overview });
    for (const provider of installed) void signIn(provider);
  }

  async function read() {
    changes = [];
    store.set({ checking: true, trouble: null });
    try {
      const answer = await service.providerOverview();
      show(changes.reduce((overview, change) => change(overview), answer));
      store.set({ checking: false, trouble: null });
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
  async function reload() {
    await loading;
    await load();
  }

  /* The reload takes seconds and is not awaited, so that the other CLI's sign-in is still polled. */
  function settle(provider: Cli, login: Login | null) {
    keep((overview) => withCli(overview, provider, (cli) => ({ ...cli, login })));
    if (login?.state === "completed") void reload();
  }

  const settleInstall = (provider: Cli, run: Install | null) =>
    keep((overview) => withCli(overview, provider, (cli) => ({ ...cli, install: cli.install && { ...cli.install, run } })));

  /** A CLI that was just installed is of no use until it is signed in. */
  async function signIn(provider: Cli) {
    await reload();
    const cli = cliOf(store.get().overview, provider);
    const method = cli?.methods[0];
    if (!cli || !isUsable(cli) || !method || cli.signedIn || cli.login?.state === "pending") return;
    try {
      settle(provider, await service.startLogin(provider, method));
    } catch (error) {
      store.set({ trouble: troubleOf(error) });
    }
  }

  const settleKey = (changed: ApiProvider) => keep((overview) => withKey(overview, changed));

  const loginOf = (provider: Cli) => cliOf(store.get().overview, provider)?.login;
  const installOf = (provider: Cli) => cliOf(store.get().overview, provider)?.install?.run;

  /** An answer that was asked for before a cancel or a new sign-in is out of date. */
  async function checkLogin(provider: Cli) {
    const asked = loginOf(provider);
    const login = await service.loginStatus(provider);
    if (loginOf(provider) === asked) settle(provider, login);
  }

  async function checkInstall(provider: Cli) {
    const asked = installOf(provider);
    const run = await service.installStatus(provider);
    if (installOf(provider) === asked) settleInstall(provider, run);
  }

  return {
    ...store,
    load,
    start: async (provider: Cli, method: LoginMethod) => settle(provider, await service.startLogin(provider, method)),
    submit: async (provider: Cli, code: string) => settle(provider, await service.submitLoginCode(provider, code)),
    cancel: async (provider: Cli) => settle(provider, await service.cancelLogin(provider)),
    install: async (provider: Cli) => settleInstall(provider, await service.startInstall(provider)),
    cancelInstall: async (provider: Cli) => settleInstall(provider, await service.cancelInstall(provider)),
    saveKey: async (provider: string, value: string) => settleKey(await service.saveProviderKey(provider, value)),
    deleteKey: async (provider: string) => settleKey(await service.deleteProviderKey(provider)),
    async poll() {
      try {
        const { overview } = store.get();
        await Promise.all([...waitingLogins(overview).map(checkLogin), ...waitingInstalls(overview).map(checkInstall)]);
        store.set({ trouble: null });
      } catch (error) {
        store.set({ trouble: troubleOf(error) });
      }
    },
  };
}
