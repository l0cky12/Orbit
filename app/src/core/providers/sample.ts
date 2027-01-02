import { EFFORTS } from "./types";
import type {
  ApiProvider, Cli, CliStatus, Effort, Install, KeyStatus, ListedModel, Login, LoginMethod, Overview, ProviderAccount, ProviderService,
} from "./types";

const listed = (id: string, efforts: readonly Effort[] = [], name = id, defaultEffort: Effort | null = null): ListedModel => ({ id, name, efforts, defaultEffort });

/* Every name below is one that the CLI or the API returned in December 2026. */
const OPENROUTER = [
  ["tencent/hy4.1-flash", "Tencent: Hy4.1 flash"],
  ["openai/gpt-6.2-cyber", "OpenAI: GPT-6.2 Cyber"],
  ["anthropic/claude-opus-5.6", "Anthropic: Claude Opus 5.6"],
  ["anthropic/claude-sonnet-5.6", "Anthropic: Claude Sonnet 5.6"],
  ["subquadratic/subq-savant-1.5", "Subquadratic: SubQ Savant 1.5"],
  ["prime-intellect/intellect-4", "Prime Intellect: INTELLECT-4"],
  ["meta/muse-glimmer-1.5", "Meta: Muse Glimmer 1.5"],
  ["google/gemini-helium", "Google: Gemini Helium"],
  ["mistralai/mistral-5-flash", "Mistral: Mistral 5 Flash"],
  ["mistralai/mistral-5-nano", "Mistral: Mistral 5 Nano"],
  ["nex-agi/nex-ic", "Nex AGI: Nex-IC"],
  ["deepseek/deepseek-v4.1-flash-1214", "DeepSeek: DeepSeek V4.1 Flash 1214"],
  ["openai/gpt-6.3-astra", "OpenAI: GPT-6.3 Astra"],
  ["google/gemini-nano-banana-3", "Google: Nano Banana 3"],
  ["meta/muse-ember-1.1", "Meta: Muse Ember 1.1"],
  ["qwen/qwen4-35b-a3b", "Qwen: Qwen4 35B A3B"],
  ["minimax/minimax-m4", "MiniMax: MiniMax M4"],
  ["z-ai/glm-5.4", "Z.ai: GLM 5.4"],
  ["amazon/ergo-1.0", "Amazon Ergo"],
  ["stepfun/step-5", "StepFun: Step 5"],
  ["inclusionai/lingsante-3.1-air-vl", "inclusionAI: LingSante 3.1 Air VL"],
  ["inclusionai/ling-3.2-air", "inclusionAI: Ling 3.2 Air"],
  ["upstage/solar-mini-4-5", "Upstage: Solar Mini 4.5"],
  ["upstage/solar-pro-4-contributor", "Upstage: Solar Pro 4 Contributor"],
  ["xiaomi/mimo-v2.6-flash-mopd", "Xiaomi: MiMo-V2.6-Flash-MOPD"],
  ["thinkingmachines/inkling-2-mini", "Thinking Machines: Inkling 2 Mini"],
] as const;

type Installed = Pick<CliStatus, "path" | "version" | "models">;

const INSTALLED: Readonly<Record<Cli, Installed>> = {
  "claude-cli": {
    path: "/home/sample/.local/bin/claude",
    version: "2.1.358",
    models: [
      listed("claude-opus-5-6", EFFORTS, "Opus 5.6"),
      listed("claude-fable-5-1", EFFORTS, "Fable 5.1"),
      listed("claude-sonnet-5-6", EFFORTS, "Sonnet 5.6"),
      listed("claude-haiku-5-5", EFFORTS, "Haiku 5.5"),
    ],
  },
  "codex-cli": {
    path: "/home/sample/.local/bin/codex",
    version: "0.180.0",
    models: [
      listed("gpt-6.3-astra", EFFORTS, "GPT-6.3-Astra", "medium"),
      listed("gpt-6.2-astra", EFFORTS, "GPT-6.2-Astra", "low"),
      listed("gpt-6.2-sol", EFFORTS, "GPT-6.2-Sol", "low"),
    ],
  },
  "grok-cli": {
    path: "/home/sample/.local/bin/grok",
    version: "1.0.112",
    models: [listed("grok-4.7"), listed("grok-4.5")],
  },
  "opencode-cli": {
    path: "/home/sample/.local/bin/opencode",
    version: "2.6.7",
    models: [listed("ollama/qwen2.5:0.5b")],
  },
};

const cli = (provider: Cli, name: string, methods: readonly LoginMethod[], npmPackage: string, found: Partial<CliStatus> = {}): CliStatus => ({
  provider, name, path: null, version: null, problem: null, models: [], signedIn: null, worksSignedOut: provider === "opencode-cli", login: null, methods,
  install: { command: `npm install --global --prefix ~/.local ${npmPackage}`, run: null },
  ...found,
});

/** An agent that agentd offers. Nobody has installed it yet. */
const agent = (id: string, brand: string, name: string, description: string, keyName: string | null, methods: readonly LoginMethod[] = []): CliStatus => ({
  provider: `acp-${id}`, name, path: null, version: null, problem: null, models: [], signedIn: null, worksSignedOut: false, login: null, methods,
  install: { command: `npm install ${id}`, run: null }, agent: { brand, description, website: null, isCustom: false, keyName },
});

const key = (name: string, configured: boolean): KeyStatus => ({ name, configured, source: configured ? "provider-keys.enc" : null, shadowedBy: null });

const api = (provider: string, status: KeyStatus | null, found: Partial<ApiProvider> = {}): ApiProvider => ({
  provider, key: status, problem: null, models: [], modelsProblem: null, ...found,
});

/** Mirrors agentd's hosted catalog for the offline browser sample. Checked in the provider tests. */
const HOSTED: readonly (readonly [provider: string, name: string, variable: string, brand?: string])[] = [
  ["opencode", "OpenCode Zen", "OPENCODE_API_KEY"],
  ["groq", "Groq", "GROQ_API_KEY"],
  ["mistral", "Mistral", "MISTRAL_API_KEY"],
  ["deepseek", "DeepSeek", "DEEPSEEK_API_KEY"],
  ["moonshot", "Moonshot AI (Kimi)", "MOONSHOT_API_KEY"],
  ["zai", "Z.ai (GLM)", "ZAI_API_KEY"],
  ["minimax", "MiniMax", "MINIMAX_API_KEY"],
  ["qwen", "Qwen (Alibaba Cloud)", "DASHSCOPE_API_KEY"],
  ["meta", "Meta (Llama API)", "LLAMA_API_KEY"],
  ["cohere", "Cohere", "COHERE_API_KEY"],
  ["perplexity", "Perplexity", "PERPLEXITY_API_KEY"],
  ["together", "Together AI", "TOGETHER_API_KEY"],
  ["fireworks", "Fireworks AI", "FIREWORKS_API_KEY"],
  ["cerebras", "Cerebras", "CEREBRAS_API_KEY"],
  ["huggingface", "Hugging Face", "HF_TOKEN"],
  ["nvidia", "NVIDIA", "NVIDIA_API_KEY"],
  ["vercel", "Vercel AI Gateway", "AI_GATEWAY_API_KEY"],
  ["deepinfra", "DeepInfra", "DEEPINFRA_API_KEY"],
  ["sambanova", "SambaNova", "SAMBANOVA_API_KEY"],
  ["nebius", "Nebius", "NEBIUS_API_KEY"],
  ["novita", "Novita AI", "NOVITA_API_KEY"],
  ["siliconflow", "SiliconFlow", "SILICONFLOW_API_KEY"],
  ["chutes", "Chutes", "CHUTES_API_KEY"],
  ["requesty", "Requesty", "REQUESTY_API_KEY"],
  ["venice", "Venice", "VENICE_API_KEY"],
  ["poe", "Poe", "POE_API_KEY"],
  ["upstage", "Upstage", "UPSTAGE_API_KEY"],
  ["stepfun", "StepFun", "STEPFUN_API_KEY"],
  ["ollama-cloud", "Ollama Cloud", "OLLAMA_API_KEY", "ollama"],
];

export const sampleOverview: Overview = {
  configured: { provider: "anthropic", model: "claude-opus-5-6", effort: "medium" },
  api: [
    api("openai", key("OPENAI_API_KEY", false)),
    api("anthropic", key("ANTHROPIC_API_KEY", true), { models: [listed("claude-opus-5-6", EFFORTS, "Claude Opus 5.6")] }),
    api("ollama", null, { models: [listed("qwen2.5:0.5b")] }),
    api("gemini", key("GEMINI_API_KEY", true), { modelsProblem: "Gemini did not accept the API key." }),
    api("openrouter", key("OPENROUTER_API_KEY", true), { models: OPENROUTER.map(([id, name]) => listed(id, ["low", "medium", "high"], name)) }),
    api("xai", key("XAI_API_KEY", false)),
    api("openai-compatible", null, { name: "OpenAI-compatible server", brand: "openai-compatible" }),
    ...HOSTED.map(([provider, name, variable, brand = provider]) => api(provider, key(variable, false), { name, brand })),
  ],
  takesAgents: true,
  cli: [
    cli("claude-cli", "Claude Code", ["browser"], "@anthropic-ai/claude-code", { ...INSTALLED["claude-cli"], signedIn: true }),
    cli("codex-cli", "Codex", ["browser", "device"], "@openai/codex", { ...INSTALLED["codex-cli"], signedIn: false }),
    cli("grok-cli", "Grok", ["device"], "@xai-official/grok"),
    cli("opencode-cli", "OpenCode", ["device"], "@opencode/cli@2"),
    agent("gemini", "gemini", "Gemini CLI", "Google's official CLI for Gemini", "Gemini API key", ["browser"]),
    agent("github-copilot-cli", "github-copilot", "GitHub Copilot", "GitHub's AI pair programmer", null, ["browser"]),
    agent("pi-acp", "pi", "Pi", "A small coding agent. It answers through OpenRouter.", "OpenRouter API key"),
    agent("kiro", "kiro", "Kiro", "The Kiro coding agent", "Kiro API key", ["device"]),
  ],
};

/** The browser preview outside the demo, where nobody has signed in yet. */
export const signedOutOverview: Overview = {
  ...sampleOverview,
  api: sampleOverview.api?.map(({ provider, key, name, brand }) => api(provider, key && { ...key, configured: false, source: null }, { ...(name && { name }), ...(brand && { brand }) })) ?? [],
  cli: sampleOverview.cli.map((cli) => ({ ...cli, signedIn: false })),
};

const LOGIN_PAGE = "https://example.com/skydocked-sample-sign-in";
const DEVICE_CHECKS = 5;
const INSTALL_CHECKS = 5;
const INSTALL_OUTPUT = [
  "npm verbose cli /usr/bin/node /usr/bin/npm",
  "npm http fetch GET 200 https://registry.npmjs.org/ 214ms",
  "npm http fetch GET 200 https://registry.npmjs.org/ 1630ms",
  "added 2 packages in 4s",
];
const INSTALL_FAILURE = [
  "npm error code EACCES",
  "npm error syscall mkdir",
  "npm error path /home/sample/.local/lib/node_modules",
  "npm error errno -13",
];

const PRIMARY = "primary";

interface SampleProviders extends ProviderService {
  replace(overview: Overview): void;
}

const savesNoKey = () => Promise.reject(new Error("The browser preview saves no keys"));

export function createSampleProviders(first = sampleOverview): SampleProviders {
  /** Like agentd: an account exists only with a sign-in or a key, and the first one that exists is the default when no other is. */
  const settled = (source: Overview, saved: readonly ProviderAccount[], setAside = source.setAside ?? []): Overview => {
    const entries = [...source.cli, ...(source.api ?? [])];
    const has = (entry: CliStatus | ApiProvider) => ("path" in entry ? entry.path !== null && primarySignIns.get(entry.provider) !== false : primaryKeys.get(entry.provider)?.configured ?? false);
    const accounts = entries.flatMap((entry) => {
      const { provider } = entry;
      const mine = saved.filter((each) => each.provider === provider);
      const own = mine.find(({ id }) => id === PRIMARY);
      const others = mine.filter(({ id }) => id !== PRIMARY);
      const key = primaryKeys.get(provider) ?? null;
      const primary = has(entry) && !setAside.includes(provider)
        ? [{ provider, id: PRIMARY, label: own?.label ?? (key ? "Saved key" : "This computer"), isDefault: own?.isDefault ?? !others.some(({ isDefault }) => isDefault), login: null, key }] : [];
      const all: readonly ProviderAccount[] = [...primary, ...others];
      const active = all.find((each) => each.isDefault && !each.isNew) ?? all.find(({ isNew }) => !isNew);
      return all.map((each) => ({ ...each, isDefault: each === active }));
    });
    const defaultOf = (provider: string) => accounts.find((each) => each.provider === provider && each.isDefault);
    return {
      ...source, accounts,
      connected: entries.filter((entry) => defaultOf(entry.provider) || (entry.models.length > 0 && ("worksSignedOut" in entry ? entry.worksSignedOut : !entry.key))).map(({ provider }) => provider),
      setAside: setAside.filter((provider) => entries.some((entry) => entry.provider === provider && has(entry))),
      cli: source.cli.map((cli) => {
        const active = defaultOf(cli.provider);
        return { ...cli, signedIn: !active ? false : active.id === PRIMARY ? primarySignIns.get(cli.provider) ?? null : active.login?.state === "completed" };
      }),
      ...(source.api && { api: source.api.map((api) => {
        const active = defaultOf(api.provider);
        const own = primaryKeys.get(api.provider);
        return { ...api, key: active && active.id !== PRIMARY ? key(api.provider, true) : own && { ...own, configured: Boolean(active) } };
      }) }),
    } as Overview;
  };
  const primarySignIns = new Map<string, boolean | null>();
  const primaryKeys = new Map<string, KeyStatus>();
  const read = (source: Overview) => {
    for (const { provider, signedIn } of source.cli) primarySignIns.set(provider, signedIn);
    for (const { provider, key } of source.api ?? []) if (key) primaryKeys.set(provider, key);
    return settled(source, source.accounts ?? []);
  };
  let overview = read(first);
  const accountChecks = new Map<string, number>();
  const checks = new Map<Cli, number>();
  const installs = new Map<Cli, number>();

  const statusOf = (provider: Cli): CliStatus => {
    const status = overview.cli.find((cli) => cli.provider === provider);
    if (!status) throw new Error(`The sample has no ${provider}`);
    return status;
  };
  /** OpenCode fails the first time, so that the preview shows a failure and a retry. */
  const failsFirst = (provider: Cli) => provider === "opencode-cli" && installs.get(provider) === 1;
  const patchInstall = (provider: Cli, run: Install, found?: Installed) => {
    const { install } = statusOf(provider);
    if (found) primarySignIns.set(provider, false);
    patch(provider, { install: install && { ...install, run }, ...(found && { ...found, signedIn: false }) });
    return run;
  };
  const patch = (provider: Cli, change: Partial<CliStatus>) => {
    overview = { ...overview, cli: overview.cli.map((cli) => (cli.provider === provider ? { ...cli, ...change } : cli)) };
    return statusOf(provider).login;
  };
  const end = (provider: Cli, login: Login, result: Pick<Login, "state" | "error">) => {
    if (result.state === "completed") primarySignIns.set(provider, true);
    const ended = patch(provider, { login: { ...login, ...result, url: null, code: null, acceptsCode: false } });
    if (result.state === "completed") overview = settled(overview, overview.accounts ?? [], overview.setAside?.filter((each) => each !== provider));
    return ended;
  };

  return {
    replace(next) {
      overview = read(next);
    },
    providerOverview: async () => overview,
    async providerAccount(provider, action) {
      if (action.action === "check") {
        const api = overview.api?.find((each) => each.provider === provider);
        if (!api || !overview.accounts?.some((each) => each.provider === provider && each.id === action.id)) throw new Error("Account unavailable.");
        return { id: action.id, login: null, models: api.models };
      }
      const accounts = overview.accounts ?? [];
      if (action.action === "restore") {
        overview = settled(overview, accounts, overview.setAside?.filter((each) => each !== provider));
        return { id: PRIMARY, login: null };
      }
      const id = action.action === "add" ? crypto.randomUUID() : action.id;
      const label = action.action === "add" ? action.label ?? `Account ${accounts.filter((each) => each.provider === provider).length + 1}` : action.action === "rename" ? action.label : undefined;
      const current = accounts.find((each) => each.id === id && each.provider === provider);
      if (label !== undefined && accounts.some((each) => each.provider === provider && each.id !== id && each.label.toLowerCase() === label.toLowerCase())) {
        throw new Error("Choose a different name for this account.");
      }
      const matches = (each: ProviderAccount) => each.provider === provider && each.id === id;
      let login = current?.login ?? null;
      if ((action.action === "add" || action.action === "login") && action.method) {
        accountChecks.set(id, 0);
        login = { state: "pending", method: action.method, url: LOGIN_PAGE, acceptsCode: provider === "claude-cli", code: action.method === "device" ? "SAMP-LE12" : null, error: null, startedAt: new Date().toISOString() };
      }
      if (login?.state === "pending" && (action.action === "cancel" || action.action === "submit" || action.action === "status")) {
        const seen = (accountChecks.get(id) ?? 0) + 1;
        accountChecks.set(id, seen);
        if (action.action !== "status" || (!login.acceptsCode && seen >= DEVICE_CHECKS)) {
          login = { ...login, state: action.action === "cancel" ? "cancelled" : "completed", acceptsCode: false, url: null, code: null };
        }
      }
      const isGone = (each: ProviderAccount) => matches(each) && (action.action === "remove" || (login?.state === "cancelled" && each.isNew));
      const next = accounts.filter((each) => !isGone(each)).map((each) => {
        if (action.action === "default" && each.provider === provider) return { ...each, isDefault: each.id === id };
        return matches(each) ? { ...each, login, isNew: Boolean(each.isNew) && login?.state !== "completed", ...(action.action === "rename" && { label: action.label }) } : each;
      });
      // Only labels and simulated status live in this preview. Keys and codes are discarded.
      if (label !== undefined && action.action === "add") next.push({ id, provider, label, ...(action.endpoint && { endpoint: action.endpoint }), login, key: null, isDefault: false, isNew: login !== null });
      const removesPrimary = action.action === "remove" && id === PRIMARY;
      if (removesPrimary && primaryKeys.get(provider)?.configured) primaryKeys.set(provider, { ...primaryKeys.get(provider)!, configured: false, source: null });
      overview = settled(overview, next, removesPrimary && primarySignIns.has(provider) ? [...(overview.setAside ?? []), provider] : overview.setAside);
      return { id, login };
    },
    async loginStatus(provider) {
      const { login } = statusOf(provider);
      if (login?.state !== "pending") return login;
      const seen = (checks.get(provider) ?? 0) + 1;
      checks.set(provider, seen);
      if (provider === "claude-cli") return patch(provider, { login: { ...login, url: LOGIN_PAGE, acceptsCode: true } });
      if (seen >= DEVICE_CHECKS) return end(provider, login, { state: "completed", error: null });
      return patch(provider, { login: { ...login, url: LOGIN_PAGE, code: login.method === "device" ? "SAMP-LE12" : null } });
    },
    async startLogin(provider: Cli, method: LoginMethod) {
      if (statusOf(provider).login?.state === "pending") throw new Error("A sign-in is already waiting");
      checks.set(provider, 0);
      return patch(provider, {
        login: { state: "pending", method, url: null, code: null, acceptsCode: false, error: null, startedAt: new Date().toISOString() },
      });
    },
    async submitLoginCode(provider, code) {
      const { login } = statusOf(provider);
      if (!login?.acceptsCode) throw new Error("No sign-in waits for a code");
      return code === "expired"
        ? end(provider, login, { state: "failed", error: "The sign-in code has expired. Start again." })
        : end(provider, login, { state: "completed", error: null });
    },
    async cancelLogin(provider) {
      const { login } = statusOf(provider);
      if (login?.state !== "pending") throw new Error("There is no sign-in to cancel");
      return end(provider, login, { state: "cancelled", error: null });
    },
    async startInstall(provider) {
      if (statusOf(provider).install?.run?.state === "pending") throw new Error("An install is already running");
      checks.set(provider, 0);
      installs.set(provider, (installs.get(provider) ?? 0) + 1);
      return patchInstall(provider, { state: "pending", output: "", error: null, startedAt: new Date().toISOString() });
    },
    async installStatus(provider) {
      const run = statusOf(provider).install?.run ?? null;
      if (run?.state !== "pending") return run;
      const seen = (checks.get(provider) ?? 0) + 1;
      checks.set(provider, seen);
      if (failsFirst(provider) && seen >= 3) {
        const output = [...INSTALL_OUTPUT.slice(0, 2), ...INSTALL_FAILURE].join("\n");
        return patchInstall(provider, { ...run, state: "failed", output, error: "npm could not write to ~/.local." });
      }
      const output = INSTALL_OUTPUT.slice(0, seen).join("\n");
      if (seen >= INSTALL_CHECKS) return patchInstall(provider, { ...run, state: "completed", output }, INSTALLED[provider]);
      return patchInstall(provider, { ...run, output });
    },
    async cancelInstall(provider) {
      const run = statusOf(provider).install?.run;
      if (run?.state !== "pending") throw new Error("There is no install to cancel");
      return patchInstall(provider, { ...run, state: "cancelled" });
    },
    async addAgent(config) {
      const { name, command } = config;
      const id = `my-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      const added = agent(id, `acp-${id}`, name, "You added this agent", null);
      const install = command.startsWith("/") ? null : { command: `npm install ${command}`, run: null };
      overview = { ...overview, cli: [...overview.cli, { ...added, install, agent: { ...added.agent!, isCustom: true, configuration: { ...config, disabled: false } } }] };
      return { provider: added.provider };
    },
    async manageAgent(provider, action) {
      const { agent } = statusOf(provider);
      if (!agent?.configuration) throw new Error("Choose one of your own agents.");
      if (action.action === "test") throw new Error("The demo cannot run commands. Test this agent in the desktop app.");
      const configuration = action.action === "edit"
        ? { ...action.config, disabled: agent.configuration.disabled }
        : { ...agent.configuration, disabled: action.action === "disable" };
      const install = configuration.disabled || configuration.command.startsWith("/") ? null : { command: `npm install ${configuration.command}`, run: null };
      patch(provider, { name: configuration.name, agent: { ...agent, configuration }, install });
      return {};
    },
    async removeAgent(provider) {
      overview = { ...overview, cli: overview.cli.filter((each) => each.provider !== provider) };
    },
    saveProviderKey: savesNoKey,
    deleteProviderKey: savesNoKey,
  };
}
