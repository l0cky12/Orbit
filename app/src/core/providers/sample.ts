import { EFFORTS } from "./types";
import type { Cli, CliStatus, Login, LoginMethod, Overview, ProviderService } from "./types";

export const sampleOverview: Overview = {
  configured: { provider: "anthropic", model: "claude-opus-5-6", effort: "medium" },
  cli: [
    {
      provider: "claude-cli", name: "Claude Code", path: "/home/sample/.local/bin/claude", version: "2.1.0", signedIn: true, login: null,
      models: ["Fable", "Opus", "Sonnet", "Haiku"].map((name) => ({ id: name.toLowerCase(), name, efforts: EFFORTS, defaultEffort: null })),
    },
    {
      provider: "codex-cli", name: "Codex", path: "/home/sample/.local/bin/codex", version: "0.150.0", signedIn: false, login: null,
      models: [
        { id: "gpt-sample", name: "GPT Sample", efforts: ["low", "medium", "high", "extra_high"], defaultEffort: "medium" },
        { id: "gpt-sample-mini", name: "GPT Sample mini", efforts: ["low", "medium"], defaultEffort: "low" },
      ],
    },
  ],
};

/** The browser preview outside the demo, where nobody has signed in yet. */
export const signedOutOverview: Overview = { ...sampleOverview, cli: sampleOverview.cli.map((cli) => ({ ...cli, signedIn: false })) };

const LOGIN_PAGE = "https://example.com/orbit-sample-sign-in";
const DEVICE_CHECKS = 5;

interface SampleProviders extends ProviderService {
  replace(overview: Overview): void;
}

const savesNoKey = () => Promise.reject(new Error("The browser preview saves no keys"));

export function createSampleProviders(first = sampleOverview): SampleProviders {
  let overview = first;
  const checks = new Map<Cli, number>();

  const statusOf = (provider: Cli): CliStatus => {
    const status = overview.cli.find((cli) => cli.provider === provider);
    if (!status) throw new Error(`The sample has no ${provider}`);
    return status;
  };
  const patch = (provider: Cli, change: Partial<CliStatus>) => {
    overview = { ...overview, cli: overview.cli.map((cli) => (cli.provider === provider ? { ...cli, ...change } : cli)) };
    return statusOf(provider).login;
  };
  const end = (provider: Cli, login: Login, result: Pick<Login, "state" | "error">) =>
    patch(provider, {
      login: { ...login, ...result, url: null, code: null, acceptsCode: false },
      ...(result.state === "completed" && { signedIn: true }),
    });

  return {
    replace(next) {
      overview = next;
    },
    providerOverview: async () => overview,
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
    saveProviderKey: savesNoKey,
    deleteProviderKey: savesNoKey,
  };
}
