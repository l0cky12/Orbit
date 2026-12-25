import type { CliLogin, CliProgram, Connector, ConnectorTool, NewConnector, Preset, ServerInput, ServerView } from "../../core/connectors/types";
import type { ConnectorsClient } from "./client";
import { oauthOf } from "./words";

const presets: readonly Preset[] = [
  {
    id: "github", label: "GitHub", description: "Repositories, issues and pull requests, through the server that GitHub hosts.",
    setup: "Create a personal access token on GitHub. The token decides what Orbit can reach.",
    setupUrl: "https://github.com/settings/personal-access-tokens/new",
    fields: [{ name: "token", label: "Personal access token", secret: true }],
    cli: { program: "gh", command: "gh auth login" },
  },
  {
    id: "google-workspace", label: "Google Workspace", description: "Gmail, Drive or Calendar, through the servers that Google hosts. Each app signs in on its own.",
    setup: "In the Google Cloud console, turn on the API and the MCP service of the app. Then create an OAuth client for a web application, mark it for use by an AI-powered agent, and add the redirect address below to it.",
    setupUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    fields: [
      {
        name: "service", label: "App", secret: false,
        options: [{ value: "gmail", label: "Gmail" }, { value: "drive", label: "Drive" }, { value: "calendar", label: "Calendar" }],
      },
      { name: "clientId", label: "Client ID", secret: false },
      { name: "clientSecret", label: "Client secret", secret: true },
    ],
    cli: null,
  },
  {
    id: "vercel", label: "Vercel", description: "Teams, projects, deployments and build logs. Orbit can only read them.",
    setup: "Create an access token on Vercel. Its scope decides which teams Orbit can reach.",
    setupUrl: "https://vercel.com/account/settings/tokens",
    fields: [{ name: "token", label: "Access token", secret: true }],
    cli: { program: "vercel", command: "vercel login" },
  },
  {
    id: "tailscale", label: "Tailscale", description: "The devices in your tailnet. Orbit can only read them.",
    setup: "Create an API access token on Tailscale. It stops working after at most 90 days, and then you replace it here.",
    setupUrl: "https://login.tailscale.com/admin/settings/keys",
    fields: [{ name: "token", label: "API access token", secret: true }],
    cli: { program: "tailscale", command: "sudo tailscale up" },
  },
];

const cliLogins: Readonly<Record<CliProgram, CliLogin>> = {
  gh: { state: "ready", account: "sample-user" },
  vercel: { state: "signed_out", error: "vercel is not signed in" },
  tailscale: { state: "missing" },
};

const tools: readonly ConnectorTool[] = [
  { name: "search", description: "Finds items by their text.", readOnly: true, safe: false },
  { name: "read_item", description: "Reads one item.", readOnly: true, safe: false },
  { name: "create_item", description: "Creates an item.", readOnly: false, safe: false },
];

const CONNECT_MS = 400;
const SIGN_IN_MS = 2500;
const LATENCY_MS = 42;
const unchecked = { checkedAt: null, latencyMs: null, toolErrors: [] };

const viewOf = (server: ServerInput): ServerView => {
  if (server.type === "stdio") return { ...server, env: Object.keys(server.env), secretEnv: Object.keys(server.secretEnv) };
  const { url, auth } = server;
  if (auth.type === "token") return { type: "http", url, auth: { type: "token", header: auth.header ?? "Authorization", hasToken: true } };
  if (auth.type === "oauth") return { type: "http", url, auth: { type: "oauth", hasClient: auth.clientId !== undefined, signedIn: false } };
  return { type: "http", url, auth: { type: "none" } };
};

const placeOf = (input: NewConnector): Pick<Connector, "name" | "preset" | "server"> => {
  if ("name" in input) return { name: input.name, preset: null, server: viewOf(input.server) };
  const { preset } = input;
  if (preset === "google-workspace" && "values" in input)
    return { name: `google-${input.values.service}`, preset, server: { type: "http", url: "https://google.example/mcp", auth: { type: "oauth", hasClient: true, signedIn: false } } };
  const program = presets.find(({ id }) => id === preset)?.cli?.program;
  const auth = "cli" in input && program ? ({ type: "cli", program } as const) : ({ type: "token", hasToken: true } as const);
  return { name: preset, preset, server: { type: "service", url: `https://${preset}.example`, auth } };
};

const needsSignIn = ({ server }: Connector) => oauthOf(server)?.signedIn === false;

/** Simulated like the rest of the browser build: nothing connects, and what the user typed is dropped. */
export function sampleClient({ connectMs = CONNECT_MS, signInMs = SIGN_IN_MS } = {}): ConnectorsClient {
  const connectors = new Map<string, Connector>();

  const find = (name: string) => {
    const connector = connectors.get(name);
    if (!connector) throw new Error("there is no such connector");
    return connector;
  };
  const save = (connector: Connector) => {
    connectors.set(connector.name, connector);
    return connector;
  };
  const connect = (connector: Connector) => {
    if (needsSignIn(connector)) return save({ ...connector, status: "needs_sign_in", toolCount: null, tools: [] });
    const waiting = save({ ...connector, status: "connecting", toolCount: null, tools: [] });
    setTimeout(() => {
      if (connectors.get(connector.name) === waiting) save({ ...waiting, status: "connected", toolCount: tools.length, tools });
    }, connectMs);
    return waiting;
  };
  const check = (connector: Connector) =>
    save({ ...connector, health: { ...connector.health, checkedAt: new Date().toISOString(), latencyMs: connector.status === "connected" ? LATENCY_MS : null } });
  const signIn = (connector: Connector) => {
    const { server } = connector;
    if (server.type !== "http" || server.auth.type !== "oauth") throw new Error("this connector has no sign-in");
    return connect({ ...connector, login: null, server: { ...server, auth: { ...server.auth, signedIn: true } } });
  };

  return {
    overview: async () => ({ redirectUrl: "http://127.0.0.1:7777/oauth/callback", presets, connectors: [...connectors.values()] }),
    add: async (input) => connect({ ...placeOf(input), enabled: true, status: "connecting", error: null, toolCount: null, tools: [], login: null, health: unchecked }),
    async update(name, change) {
      const connector = find(name);
      if ("token" in change) return connector.enabled ? connect(connector) : connector;
      if ("safe" in change) return save({ ...connector, tools: connector.tools.map((tool) => ({ ...tool, safe: change.safe[tool.name] ?? tool.safe })) });
      if (change.enabled) return connect({ ...connector, enabled: true });
      return save({ ...connector, enabled: false, status: "disabled", toolCount: null, tools: [] });
    },
    cliLogin: async (program) => cliLogins[program],
    reconnect: async (name) => connect(find(name)),
    remove: async (name) => void connectors.delete(name),
    async startLogin(name) {
      const waiting = save({ ...find(name), login: { state: "pending", url: "about:blank", error: null } });
      setTimeout(() => connectors.get(name) === waiting && signIn(waiting), signInMs);
      return waiting;
    },
    finishLogin: async (name) => signIn(find(name)),
    cancelLogin: async (name) => save({ ...find(name), login: null }),
    check: async (name) => check(find(name)),
  };
}
