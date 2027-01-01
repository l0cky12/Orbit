import { z } from 'zod';
import { SIGN_IN_COMMANDS, type CliProgram } from './cli-accounts.js';
import { githubApp, installUrl } from './github-app.js';
import { githubClientId } from './github-login.js';
import { oauth, SecretText, TAILNET_CONNECTOR, type ConnectorServer } from './store.js';

type Field = { name: string; label: string; secret: boolean; options?: { value: string; label: string }[] };

type Built = { name: string; server: ConnectorServer };

export type Preset = {
  id: string;
  label: string;
  description: string;
  category?: string;
  setup: string;
  setupUrl: string;
  fields: Field[];
  build(values: Record<string, string>): Built;
  cli?: { program: CliProgram } & Built;
};

export const GITHUB_URL = 'https://api.githubcopilot.com/mcp/';
const VERCEL_API_URL = 'https://api.vercel.com';

const googleServices = [
  { value: 'gmail', label: 'Gmail', host: 'gmailmcp', scopes: ['gmail.readonly', 'gmail.compose', 'gmail.modify'] },
  { value: 'drive', label: 'Drive', host: 'drivemcp', scopes: ['drive.readonly', 'drive.file'] },
  {
    value: 'calendar',
    label: 'Calendar',
    host: 'calendarmcp',
    scopes: ['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'calendar.events'],
  },
];

const browserPresets = [
  {
    id: 'airtable',
    label: 'Airtable',
    category: 'Productivity',
    description: 'Bases, tables and records.',
    url: 'https://mcp.airtable.com/mcp',
    setupUrl: 'https://airtable.com/developers/agents/mcp/getting-started',
  },
  {
    id: 'amplitude',
    label: 'Amplitude',
    category: 'Data & analytics',
    description: 'Product analytics and experiments for Amplitude projects.',
    url: 'https://mcp.amplitude.com/mcp',
    setupUrl: 'https://amplitude.com/docs/amplitude-ai/amplitude-mcp',
  },
  {
    id: 'apollo',
    label: 'Apollo',
    category: 'Sales',
    description: 'Prospects, companies and outreach in Apollo.',
    url: 'https://mcp.apollo.io/mcp',
    setupUrl: 'https://docs.apollo.io/docs/apollo-mcp',
  },
  {
    id: 'atlassian',
    label: 'Atlassian',
    category: 'Productivity',
    description: 'Jira issues, Confluence pages and other Atlassian work.',
    url: 'https://mcp.atlassian.com/v2/mcp',
    setupUrl: 'https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/',
  },
  {
    id: 'attio',
    label: 'Attio',
    category: 'Sales',
    description: 'Companies, people and deals in your CRM.',
    url: 'https://mcp.attio.com/mcp',
    setupUrl: 'https://docs.attio.com/mcp/overview',
  },
  {
    id: 'canva',
    label: 'Canva',
    category: 'Design & media',
    description: 'Search, edit and export Canva designs and assets.',
    url: 'https://mcp.canva.com/mcp',
    setupUrl: 'https://www.canva.com/help/canva-mcp-server/',
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    category: 'Developer tools',
    description: 'Cloudflare accounts and services.',
    url: 'https://mcp.cloudflare.com/mcp',
    setupUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/',
  },
  {
    id: 'consensus',
    label: 'Consensus',
    category: 'Research',
    description: 'Search scholarly articles and retrieve citations.',
    url: 'https://mcp.consensus.app/mcp',
    setupUrl: 'https://docs.consensus.app/mcp-clients/other-mcp-clients',
  },
  {
    id: 'datadog',
    label: 'Datadog',
    category: 'Developer tools',
    description: 'Observability data for Datadog US1.',
    url: 'https://mcp.datadoghq.com/v1/mcp',
    setupUrl: 'https://docs.datadoghq.com/mcp_server/',
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    category: 'Developer tools',
    description: 'Projects, issues, merge requests and pipelines on GitLab.com.',
    url: 'https://gitlab.com/api/v4/mcp',
    setupUrl: 'https://docs.gitlab.com/user/model_context_protocol/mcp_server/',
  },
  {
    id: 'granola',
    label: 'Granola',
    category: 'Productivity',
    description: 'Meeting notes and transcripts.',
    url: 'https://mcp.granola.ai/mcp',
    setupUrl: 'https://docs.granola.ai/help-center/sharing/integrations/mcp',
  },
  {
    id: 'intercom',
    label: 'Intercom',
    category: 'Communication',
    description: 'Inbox conversations and contacts for Intercom US.',
    url: 'https://mcp.intercom.com/mcp',
    setupUrl: 'https://developers.intercom.com/docs/guides/mcp',
  },
  {
    id: 'klaviyo',
    label: 'Klaviyo',
    category: 'Marketing',
    description: 'Campaigns, audiences and marketing reports.',
    url: 'https://mcp.klaviyo.com/mcp',
    setupUrl: 'https://developers.klaviyo.com/en/docs/connect_to_the_klaviyo_mcp_server',
  },
  {
    id: 'linear',
    label: 'Linear',
    category: 'Productivity',
    description: 'Issues, projects and teams.',
    url: 'https://mcp.linear.app/mcp',
    setupUrl: 'https://linear.app/docs/mcp',
  },
  {
    id: 'mixpanel',
    label: 'Mixpanel',
    category: 'Data & analytics',
    description: 'Events and reports for Mixpanel US.',
    url: 'https://mcp.mixpanel.com/mcp',
    setupUrl: 'https://docs.mixpanel.com/docs/mcp',
  },
  {
    id: 'monday',
    label: 'monday.com',
    category: 'Business & operations',
    description: 'Boards, items and workspaces.',
    url: 'https://mcp.monday.com/mcp',
    setupUrl: 'https://github.com/mondaycom/mcp',
  },
  {
    id: 'neon',
    label: 'Neon',
    category: 'Developer tools',
    description: 'Postgres projects, branches and databases.',
    url: 'https://mcp.neon.tech/mcp',
    setupUrl: 'https://neon.com/docs/ai/neon-mcp-server',
  },
  {
    id: 'notion',
    label: 'Notion',
    category: 'Productivity',
    description: 'Workspace pages and databases.',
    url: 'https://mcp.notion.com/mcp',
    setupUrl: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
  },
  {
    id: 'paypal',
    label: 'PayPal',
    category: 'Finance',
    description: 'Payments and account operations in PayPal.',
    url: 'https://mcp.paypal.com/mcp',
    setupUrl: 'https://developer.paypal.com/ai-tools/mcp-server/',
  },
  {
    id: 'posthog',
    label: 'PostHog',
    category: 'Data & analytics',
    description: 'Product analytics, experiments and feature flags.',
    url: 'https://mcp.posthog.com/mcp',
    setupUrl: 'https://posthog.com/docs/model-context-protocol',
  },
  {
    id: 'scholar-gateway',
    label: 'Wiley Scholar Gateway',
    category: 'Research',
    description: 'Search Wiley journals for passages and citations.',
    url: 'https://connector.scholargateway.ai/v2/mcp',
    setupUrl: 'https://docs.scholargateway.ai/',
  },
  {
    id: 'sentry',
    label: 'Sentry',
    category: 'Developer tools',
    description: 'Errors, issues and project diagnostics.',
    url: 'https://mcp.sentry.dev/mcp',
    setupUrl: 'https://mcp.sentry.dev/',
  },
  {
    id: 'stripe',
    label: 'Stripe',
    category: 'Finance',
    description: 'Stripe payments, customers and subscriptions.',
    url: 'https://mcp.stripe.com',
    setupUrl: 'https://docs.stripe.com/mcp',
  },
  {
    id: 'todoist',
    label: 'Todoist',
    category: 'Productivity',
    description: 'Tasks, projects and sections.',
    url: 'https://ai.todoist.net/mcp',
    setupUrl: 'https://github.com/Doist/todoist-ai',
  },
  {
    id: 'webflow',
    label: 'Webflow',
    category: 'Design & media',
    description: 'Design and manage Webflow sites.',
    url: 'https://mcp.webflow.com/mcp',
    setupUrl: 'https://github.com/webflow/mcp-server',
  },
].map(({ url, ...preset }): Preset => ({
  ...preset,
  setup: 'Sign in with your account in your browser.',
  fields: [],
  build: () => ({ name: preset.id, server: { type: 'http', url, auth: oauth({}) } }),
}));

export const presets: Preset[] = [
  {
    id: 'github',
    category: 'Developer tools',
    label: 'GitHub',
    description: 'Repositories, issues and pull requests, through the server that GitHub hosts.',
    setup: 'Create a personal access token on GitHub. The token decides what Skydocked can reach.',
    setupUrl: 'https://github.com/settings/personal-access-tokens/new',
    fields: [{ name: 'token', label: 'Personal access token', secret: true }],
    build: ({ token }) => ({
      name: 'github',
      server: { type: 'http', url: GITHUB_URL, auth: token === undefined ? oauth({}) : { type: 'token', header: 'Authorization', token } },
    }),
    cli: { program: 'gh', name: 'github', server: { type: 'http', url: GITHUB_URL, auth: { type: 'cli', program: 'gh' } } },
  },
  {
    id: 'google-workspace',
    category: 'Productivity',
    label: 'Google Workspace',
    description: 'Gmail, Drive or Calendar, through the servers that Google hosts. Each app signs in on its own.',
    setup: 'In the Google Cloud console, turn on the API and the MCP service of the app. Then create an OAuth client for a web application, mark it for use by an AI-powered agent, and add the redirect address below to it.',
    setupUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    fields: [
      { name: 'service', label: 'App', secret: false, options: googleServices.map(({ value, label }) => ({ value, label })) },
      { name: 'clientId', label: 'Client ID', secret: false },
      { name: 'clientSecret', label: 'Client secret', secret: true },
    ],
    build: ({ service, clientId, clientSecret }) => {
      const app = googleServices.find(({ value }) => value === service);
      if (!app) throw new Error(`there is no Google app ${service}`);
      return {
        name: `google-${app.value}`,
        server: {
          type: 'http',
          url: `https://${app.host}.googleapis.com/mcp/v1self`,
          auth: oauth({
            clientId,
            clientSecret,
            scope: app.scopes.map((scope) => `https://www.googleapis.com/auth/${scope}`).join(' '),
            authorizeParams: { access_type: 'offline', prompt: 'consent' },
          }),
        },
      };
    },
  },
  {
    id: 'vercel',
    category: 'Developer tools',
    label: 'Vercel',
    description: 'Teams, projects, deployments and build logs.',
    setup: 'Sign in on Vercel and choose which teams and projects Skydocked can access.',
    setupUrl: 'https://vercel.com/docs/agent-resources/vercel-mcp',
    fields: [],
    build: ({ token }) => ({
      name: 'vercel',
      server: token === undefined
        ? { type: 'http', url: 'https://mcp.vercel.com/', auth: oauth({}) }
        : { type: 'service', service: 'vercel', url: VERCEL_API_URL, auth: { type: 'token', token } },
    }),
    cli: { program: 'vercel', name: 'vercel', server: { type: 'service', service: 'vercel', url: VERCEL_API_URL, auth: { type: 'cli' } } },
  },
  {
    id: 'tailscale',
    category: 'Developer tools',
    label: 'Tailscale',
    description: 'Your tailnets. Skydocked joins each one as a device of its own.',
    setup: 'You sign in on the Tailscale page in your browser. It works without Tailscale on this computer.',
    setupUrl: 'https://login.tailscale.com/admin/machines',
    fields: [],
    build: () => ({ name: TAILNET_CONNECTOR, server: { type: 'tailnet', accounts: [] } }),
  },
  ...browserPresets,
];

export function presetView({ build: _, cli, ...preset }: Preset) {
  if (preset.id === 'vercel') return { ...preset, cli: null };
  const app = preset.id === 'github' && githubApp();
  if (app) {
    return { ...preset, githubApp: true, setup: 'Choose an account and repositories on GitHub.', setupUrl: installUrl(app.slug), fields: [], cli: null };
  }
  if (preset.id === 'github' && githubClientId()) {
    return { ...preset, setup: 'Sign in with GitHub in your browser.', setupUrl: 'https://github.com/login/device', fields: [], cli: null };
  }
  return { ...preset, cli: cli ? { program: cli.program, command: SIGN_IN_COMMANDS[cli.program] } : null };
}

export function valuesSchema({ id, fields }: Preset): z.ZodType<Record<string, string>> {
  if (id === 'github' || id === 'vercel') return z.union([z.strictObject({}), z.strictObject({ token: SecretText })]);
  const text = z.string().regex(/^[\x21-\x7e]{1,500}$/, 'must be one line without spaces');
  return z.strictObject(
    Object.fromEntries(fields.map(({ name, secret, options }) => [name, options ? z.enum(options.map(({ value }) => value)) : secret ? SecretText : text])),
  );
}
