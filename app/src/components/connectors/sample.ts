import { sharedSampleRules } from "../dialogs/tool-rules";
import type { CliLogin, CliProgram, Connector, ConnectorTool, NewConnector, Preset, ServerInput, ServerView, TailnetAccount } from "../../core/connectors/types";
import type { ConnectorsClient } from "./client";
import { oauthOf, TAILNET, tailnetsOf } from "./words";

const presets: readonly Preset[] = [
  {
    id: "github", label: "GitHub", description: "Repositories, issues and pull requests, through the server that GitHub hosts.",
    setup: "Sign in with GitHub in your browser.",
    setupUrl: "https://github.com/login/device",
    fields: [],
    cli: null,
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
    id: "cloudflare", label: "Cloudflare", description: "Cloudflare accounts and services.",
    setup: "Sign in to Cloudflare and select the resources Skydocked can access.",
    setupUrl: "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/",
    fields: [],
    cli: null,
  },
  {
    id: "vercel", label: "Vercel", description: "Teams, projects, deployments and build logs.",
    setup: "Sign in on Vercel and choose which teams and projects Skydocked can access.",
    setupUrl: "https://vercel.com/docs/agent-resources/vercel-mcp",
    fields: [],
    cli: null,
  },
  {
    id: "tailscale", label: "Tailscale", description: "Your tailnets. Skydocked joins each one as a device of its own.",
    setup: "You sign in on the Tailscale page in your browser. It works without Tailscale on this computer.",
    setupUrl: "https://login.tailscale.com/admin/machines",
    fields: [],
    cli: null,
  },
];

const cliLogins: Readonly<Record<CliProgram, CliLogin>> = {
  gh: { state: "ready", account: "sample-user" },
  vercel: { state: "signed_out", error: "vercel is not signed in" },
};

const tools: readonly ConnectorTool[] = [
  { name: "search", description: "Finds items by their text.", readOnly: true, safe: false },
  { name: "read_item", description: "Reads one item.", readOnly: true, safe: false },
  { name: "create_item", description: "Creates an item.", readOnly: false, safe: false },
];

const tailnetTools: readonly ConnectorTool[] = [
  { name: "status", description: "Lists the Tailscale accounts and the devices of each tailnet.", readOnly: true, safe: false },
  { name: "check_host", description: "Checks whether a device or a port in the tailnet answers.", readOnly: true, safe: false },
  { name: "dns_query", description: "Looks up a name with the DNS of the tailnet.", readOnly: true, safe: false },
  { name: "ping", description: "Pings a device over Tailscale.", readOnly: true, safe: false },
  { name: "add_tailnet", description: "Opens the Tailscale sign-in page to add an account.", readOnly: false, safe: false },
  { name: "set_default", description: "Picks the account that the other tools use.", readOnly: false, safe: false },
];
const people = [
  { login: "you@example.com", tailnet: "tail1a2b3.ts.net" },
  { login: "you@work.example", tailnet: "tail4c5d6.ts.net" },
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
  if (preset === "github" && "values" in input && !input.values.token)
    return { name: preset, preset, server: { type: "http", url: "https://api.githubcopilot.com/mcp/", auth: { type: "oauth", hasClient: true, signedIn: false } } };
  if (preset === "cloudflare")
    return { name: preset, preset, server: { type: "http", url: "https://mcp.cloudflare.com/mcp", auth: { type: "oauth", hasClient: false, signedIn: false } } };
  if (preset === "vercel" && "values" in input && input.values.token === undefined)
    return { name: preset, preset, server: { type: "http", url: "https://mcp.vercel.com/", auth: { type: "oauth", hasClient: false, signedIn: false } } };
  if (preset === TAILNET) return { name: preset, preset, server: { type: "tailnet", accounts: [] } };
  if (preset === "google-workspace" && "values" in input)
    return { name: `google-${input.values.service}`, preset, server: { type: "http", url: "https://google.example/mcp", auth: { type: "oauth", hasClient: true, signedIn: false } } };
  const auth = "cli" in input && preset === "vercel" ? ({ type: "cli", program: preset } as const) : ({ type: "token", hasToken: true } as const);
  return { name: preset, preset, server: { type: "service", url: `https://${preset}.example`, auth } };
};

const needsSignIn = ({ server }: Connector) => oauthOf(server)?.signedIn === false || (server.type === "tailnet" && server.accounts.length === 0);
const toolsOf = ({ server, preset }: Connector) => {
  if (server.type === "tailnet") return tailnetTools;
  if (preset === "cloudflare") return [
    { name: "search", description: "Search the Cloudflare API.", readOnly: true, safe: false },
    { name: "execute", description: "Run Cloudflare API calls.", readOnly: false, safe: false },
  ];
  return tools;
};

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
      if (connectors.get(connector.name) === waiting) save({ ...waiting, status: "connected", toolCount: toolsOf(waiting).length, tools: toolsOf(waiting) });
    }, connectMs);
    return waiting;
  };
  const check = (connector: Connector) =>
    save({ ...connector, health: { ...connector.health, checkedAt: new Date().toISOString(), latencyMs: connector.status === "connected" ? LATENCY_MS : null } });
  const withAccounts = (connector: Connector, accounts: readonly TailnetAccount[]) => connect({ ...connector, login: null, server: { type: "tailnet", accounts } });
  const signIn = (connector: Connector) => {
    const { server } = connector;
    if (server.type === "tailnet") {
      const person = people[server.accounts.length % people.length]!;
      return withAccounts(connector, [...server.accounts, { ...person, id: crypto.randomUUID(), status: "connected", error: null }]);
    }
    if (server.type !== "http" || server.auth.type !== "oauth") throw new Error("this connector has no sign-in");
    return connect({ ...connector, login: null, server: { ...server, auth: { ...server.auth, signedIn: true, ...(connector.preset === "github" && { account: "sample-user" }) } } });
  };

  return {
    overview: async () => ({ redirectUrl: "http://127.0.0.1:7777/oauth/callback", presets, connectors: [...connectors.values()] }),
    async add(input) {
      const place = placeOf(input);
      sharedSampleRules().clearGrants(place.name);
      return connect({ ...place, enabled: true, status: "connecting", error: null, toolCount: null, tools: [], login: null, health: unchecked });
    },
    async update(name, change) {
      const connector = find(name);
      if ("token" in change) return connector.enabled ? connect(connector) : connector;
      if ("safe" in change) return save({ ...connector, tools: connector.tools.map((tool) => ({ ...tool, safe: change.safe[tool.name] ?? tool.safe })) });
      if ("defaultAccount" in change) {
        const isDefault = ({ id }: TailnetAccount) => id === change.defaultAccount;
        const accounts = tailnetsOf(connector);
        return save({ ...connector, server: { type: "tailnet", accounts: [...accounts.filter(isDefault), ...accounts.filter((account) => !isDefault(account))] } });
      }
      if (change.enabled) return connect({ ...connector, enabled: true });
      return save({ ...connector, enabled: false, login: null, status: "disabled", toolCount: null, tools: [] });
    },
    cliLogin: async (program) => cliLogins[program],
    reconnect: async (name) => connect(find(name)),
    async remove(name) {
      if (connectors.delete(name)) sharedSampleRules().clearGrants(name);
    },
    async startLogin(name) {
      const waiting = save({ ...find(name), login: { state: "pending", url: "about:blank", error: null, ...(name === "github" && { userCode: "DEMO-CODE" }) } });
      setTimeout(() => {
        const current = connectors.get(name);
        if (current && current.login === waiting.login) signIn(current);
      }, signInMs);
      return waiting;
    },
    finishLogin: async (name) => signIn(find(name)),
    cancelLogin: async (name) => save({ ...find(name), login: null }),
    async removeAccount(name, account) {
      const connector = find(name);
      const remaining = tailnetsOf(connector).filter(({ id }) => id !== account);
      if (!remaining.length) sharedSampleRules().clearGrants(name);
      return withAccounts(connector, remaining);
    },
    async check(name) {
      const connector = find(name);
      return connector.status === "connecting" ? connector : check(connector);
    },
  };
}
