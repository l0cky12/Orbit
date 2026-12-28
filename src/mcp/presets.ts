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
  setup: string;
  setupUrl: string;
  fields: Field[];
  build(values: Record<string, string>): Built;
  cli?: { program: CliProgram } & Built;
};

export const GITHUB_URL = 'https://api.githubcopilot.com/mcp/';
const VERCEL_URL = 'https://api.vercel.com';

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

export const presets: Preset[] = [
  {
    id: 'github',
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
    label: 'Vercel',
    description: 'Teams, projects, deployments and build logs. Skydocked can only read them.',
    setup: 'Create an access token on Vercel. Its scope decides which teams Skydocked can reach.',
    setupUrl: 'https://vercel.com/account/settings/tokens',
    fields: [{ name: 'token', label: 'Access token', secret: true }],
    build: ({ token = '' }) => ({ name: 'vercel', server: { type: 'service', service: 'vercel', url: VERCEL_URL, auth: { type: 'token', token } } }),
    cli: { program: 'vercel', name: 'vercel', server: { type: 'service', service: 'vercel', url: VERCEL_URL, auth: { type: 'cli' } } },
  },
  {
    id: 'tailscale',
    label: 'Tailscale',
    description: 'Your tailnets. Skydocked joins each one as a device of its own.',
    setup: 'You sign in on the Tailscale page in your browser. It works without Tailscale on this computer.',
    setupUrl: 'https://login.tailscale.com/admin/machines',
    fields: [],
    build: () => ({ name: TAILNET_CONNECTOR, server: { type: 'tailnet', accounts: [] } }),
  },
];

export function presetView({ build: _, cli, ...preset }: Preset) {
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
  if (id === 'github') return z.union([z.strictObject({}), z.strictObject({ token: SecretText })]);
  const text = z.string().regex(/^[\x21-\x7e]{1,500}$/, 'must be one line without spaces');
  return z.strictObject(
    Object.fromEntries(fields.map(({ name, secret, options }) => [name, options ? z.enum(options.map(({ value }) => value)) : secret ? SecretText : text])),
  );
}
