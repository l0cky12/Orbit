import { createStore } from "../../lib/store";
import { isUsable } from "./catalog";
import type { AccountAction, ApiProvider, Cli, CliStatus, Install, Login, LoginMethod, NewAgent, Overview, OverviewAnswer, ProviderService } from "./types";

interface Providers {
  readonly overview: Overview | null;
  /** Only the provider that agentd is set up with, for the time before the overview. */
  readonly configured: Overview | null;
  readonly checkedAt?: number;
  readonly checking: boolean;
  /** The last check that ended has failed, so the overview is from before it. */
  readonly isStale: boolean;
  readonly trouble: string | null;
}

const waiting = (overview: Overview | null, runOf: (cli: CliStatus) => Login | Install | null): readonly Cli[] =>
  overview?.cli.filter((cli) => runOf(cli)?.state === "pending").map(({ provider }) => provider) ?? [];

const waitingLogins = (overview: Overview | null) => waiting(overview, ({ login }) => login);
const waitingInstalls = (overview: Overview | null) => waiting(overview, ({ install }) => install?.run ?? null);

const waitingAccounts = (overview: Overview | null) => overview?.accounts?.filter(({ login }) => login?.state === "pending") ?? [];

export const isWaiting = (overview: Overview | null) => waitingAccounts(overview).length + waitingLogins(overview).length + waitingInstalls(overview).length > 0;

const withCli = (overview: Overview, provider: Cli, change: (cli: CliStatus) => CliStatus): Overview => ({
  ...overview,
  cli: overview.cli.map((cli) => (cli.provider === provider ? change(cli) : cli)),
});

const cliOf = (overview: Overview | null, provider: Cli) => overview?.cli.find((cli) => cli.provider === provider);

const withKey = (overview: Overview, changed: ApiProvider): Overview => ({
  ...overview,
  ...(overview.accounts && {
    accounts: overview.accounts.map((account) => account.provider === changed.provider && account.id === "primary" && account.isDefault ? { ...account, key: changed.key } : account),
  }),
  api: (overview.api ?? []).map((each) => (each.provider === changed.provider ? changed : each)),
});

/** An agent is a program with an account like the others, so the app shows them together. */
const inOne = ({ agents, ...overview }: OverviewAnswer): Overview => ({
  ...overview,
  ...(agents && {
    takesAgents: true,
    cli: [...overview.cli, ...agents.map(({ brand, description, website, isCustom, keyName, configuration, ...cli }) => ({ ...cli, agent: { brand, description, website, isCustom, keyName, ...(configuration && { configuration }) } }))],
  }),
});

export function createProviders(service: ProviderService, troubleOf: (error: unknown) => string) {
  const store = createStore<Providers>({ overview: null, configured: null, checking: false, isStale: false, trouble: null });
  let loading: Promise<void> | null = null;
  let loadingConfigured: Promise<void> | null = null;
  /* An overview takes seconds, so a sign-in or a key can change after agentd answered. What was seen since the request began wins. */
  let changes: ((overview: Overview) => Overview)[] = [];

  const keep = (change: (overview: Overview) => Overview) => {
    if (loading) changes.push(change);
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
      const answer = inOne(await service.providerOverview());
      show(changes.reduce((overview, change) => change(overview), answer));
      store.set({ checking: false, isStale: false, trouble: null, checkedAt: Date.now() });
    } catch (error) {
      store.set({ checking: false, isStale: true, trouble: troubleOf(error) });
    }
  }

  function load() {
    loading ??= read().finally(() => {
      loading = null;
    });
    return loading;
  }

  /** Without an answer the overview still comes, and it reports the trouble. */
  function loadConfigured() {
    loadingConfigured ??= service.providerOverview(true)
      .then((configured) => store.set({ configured }), () => {})
      .finally(() => {
        loadingConfigured = null;
      });
    return loadingConfigured;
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
      if (cli.agent) return void await account(provider, { action: "add", method });
      settle(provider, await service.startLogin(provider, method));
    } catch (error) {
      store.set({ trouble: troubleOf(error) });
    }
  }

  const settleKey = (changed: ApiProvider) => {
    keep((overview) => withKey(overview, changed));
    // A key makes an account or takes it away, and only agentd knows which one is the default then.
    if (store.get().overview?.accounts) void reload();
  };

  async function account(provider: string, action: AccountAction) {
    const before = store.get().overview?.accounts?.find((each) => each.provider === provider && "id" in action && each.id === action.id);
    const { id, login } = await service.providerAccount(provider, action);
    if (action.action === "status" && before?.login !== store.get().overview?.accounts?.find((each) => each.id === id)?.login) return id;
    if (action.action === "add") {
      // Show the sign-in immediately, without waiting for a fresh probe of every CLI.
      const added = { id, provider, label: action.label ?? "New account", login, key: null, isDefault: false, isNew: login !== null };
      keep((overview) => overview.accounts && !overview.accounts.some((each) => each.id === id)
        ? { ...overview, accounts: [...overview.accounts, added] }
        : overview);
      if (!login) await reload();
    } else if (action.action === "remove" || (login?.state === "cancelled" && before?.isNew)) {
      keep((overview) => overview.accounts ? { ...overview, accounts: overview.accounts.filter((each) => each.provider !== provider || each.id !== id) } : overview);
      if (action.action === "remove") await reload();
    } else if (action.action === "rename") {
      const { label } = action;
      keep((overview) => overview.accounts ? {
        ...overview, accounts: overview.accounts.map((each) => each.provider === provider && each.id === id ? { ...each, label } : each),
      } : overview);
    } else if (login && action.action !== "default") {
      keep((overview) => overview.accounts ? {
        ...overview, accounts: overview.accounts.map((each) => each.provider === provider && each.id === id ? { ...each, login } : each),
      } : overview);
      if (login.state === "completed" && (before?.isDefault || before?.isNew)) void reload();
    } else await reload();
    return id;
  }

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
    async addAgent(agent: NewAgent) {
      const { provider } = await service.addAgent(agent);
      await reload();
      return provider;
    },
    async manageAgent(provider: string, action: import("./types").AgentAction) {
      const result = await service.manageAgent(provider, action);
      await reload();
      return result;
    },
    async removeAgent(provider: string) {
      await service.removeAgent(provider);
      await reload();
    },
    loadConfigured,
    account,
    async accountModels(provider: string, id: string) {
      const answer = await service.providerAccount(provider, { action: "check", id });
      if (answer.id !== id || !answer.models) throw new Error("The provider did not return a model list for this account.");
      return answer.models;
    },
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
        await Promise.all([...waitingLogins(overview).map(checkLogin), ...waitingInstalls(overview).map(checkInstall), ...waitingAccounts(overview).map(({ id, provider }) => account(provider, { action: "status", id }))]);
        if (!store.get().isStale) store.set({ trouble: null });
      } catch (error) {
        store.set({ trouble: troubleOf(error) });
      }
    },
  };
}
