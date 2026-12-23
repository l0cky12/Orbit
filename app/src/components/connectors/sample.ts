import type { Connector, ConnectorsClient, ConnectorTool, NewConnector, Preset, ServerInput, ServerView } from "./client";

const presets: readonly Preset[] = [
  {
    id: "github", label: "GitHub", description: "Repositories, issues and pull requests, through the server that GitHub hosts.",
    setup: "Create a personal access token on GitHub. The token decides what Orbit can reach.",
    setupUrl: "https://github.com/settings/personal-access-tokens/new",
    fields: [{ name: "token", label: "Personal access token", help: "", secret: true }],
  },
  {
    id: "tailscale", label: "Tailscale", description: "Devices, users and access rules of your tailnet.",
    setup: "Create an API access token in the Tailscale admin console.",
    setupUrl: "https://login.tailscale.com/admin/settings/keys",
    fields: [{ name: "apiKey", label: "API access token", help: "", secret: true }],
  },
  {
    id: "google-workspace", label: "Google Workspace", description: "Gmail, Drive or Calendar, through the servers that Google hosts. Each app signs in on its own.",
    setup: "Create an OAuth client for a web application in the Google Cloud console and add the redirect address below to it.",
    setupUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    fields: [
      {
        name: "service", label: "App", help: "", secret: false,
        options: [{ value: "gmail", label: "Gmail" }, { value: "drive", label: "Drive" }, { value: "calendar", label: "Calendar" }],
      },
      { name: "clientId", label: "Client ID", help: "", secret: false },
      { name: "clientSecret", label: "Client secret", help: "", secret: true },
    ],
  },
];

const tools: readonly ConnectorTool[] = [
  { name: "search", description: "Finds items by their text.", readOnly: true, safe: false },
  { name: "read_item", description: "Reads one item.", readOnly: true, safe: false },
  { name: "create_item", description: "Creates an item.", readOnly: false, safe: false },
];

const CONNECT_MS = 400;
const SIGN_IN_MS = 2500;

const viewOf = (server: ServerInput): ServerView => {
  if (server.type === "stdio") return { ...server, env: Object.keys(server.env), secretEnv: Object.keys(server.secretEnv) };
  const { url, auth } = server;
  if (auth.type === "token") return { type: "http", url, auth: { type: "token", header: auth.header ?? "Authorization", hasToken: true } };
  if (auth.type === "oauth") return { type: "http", url, auth: { type: "oauth", hasClient: auth.clientId !== undefined, signedIn: false } };
  return { type: "http", url, auth: { type: "none" } };
};

const placeOf = (input: NewConnector): Pick<Connector, "name" | "preset" | "server"> => {
  if ("name" in input) return { name: input.name, preset: null, server: viewOf(input.server) };
  const { preset, values } = input;
  if (preset === "tailscale") return { name: preset, preset, server: { type: "stdio", command: "npx", args: ["-y", "tailscale-mcp"], env: [], secretEnv: ["TAILSCALE_API_KEY"] } };
  if (preset === "github") return { name: preset, preset, server: { type: "http", url: "https://github.example/mcp", auth: { type: "token", header: "Authorization", hasToken: true } } };
  return { name: `google-${values.service}`, preset, server: { type: "http", url: "https://google.example/mcp", auth: { type: "oauth", hasClient: true, signedIn: false } } };
};

const needsSignIn = ({ server }: Connector) => server.type === "http" && server.auth.type === "oauth" && !server.auth.signedIn;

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
  const signIn = (connector: Connector) => {
    const { server } = connector;
    if (server.type !== "http" || server.auth.type !== "oauth") throw new Error("this connector has no sign-in");
    return connect({ ...connector, login: null, server: { ...server, auth: { ...server.auth, signedIn: true } } });
  };

  return {
    overview: async () => ({ redirectUrl: "http://127.0.0.1:7777/oauth/callback", presets, connectors: [...connectors.values()] }),
    add: async (input) => connect({ ...placeOf(input), enabled: true, status: "connecting", error: null, toolCount: null, tools: [], login: null }),
    async update(name, change) {
      const connector = find(name);
      if ("safeTools" in change) return save({ ...connector, tools: connector.tools.map((tool) => ({ ...tool, safe: change.safeTools.includes(tool.name) })) });
      if (change.enabled) return connect({ ...connector, enabled: true });
      return save({ ...connector, enabled: false, status: "disabled", toolCount: null, tools: [] });
    },
    remove: async (name) => void connectors.delete(name),
    async startLogin(name) {
      const waiting = save({ ...find(name), login: { state: "pending", url: "about:blank", error: null } });
      setTimeout(() => connectors.get(name) === waiting && signIn(waiting), signInMs);
      return waiting;
    },
    finishLogin: async (name) => signIn(find(name)),
    cancelLogin: async (name) => save({ ...find(name), login: null }),
  };
}
