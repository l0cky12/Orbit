import { z } from 'zod';
import { oauth, SecretText, type ConnectorServer } from './store.js';

type Field = { name: string; label: string; help: string; secret: boolean; options?: { value: string; label: string }[] };

export type Preset = {
  id: string;
  label: string;
  description: string;
  setup: string;
  setupUrl: string;
  fields: Field[];
  build(values: Record<string, string>): { name: string; server: ConnectorServer };
};

const TAILSCALE_PACKAGE = '@yawlabs/tailscale-mcp@0.25.1';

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
    setup: 'Create a personal access token on GitHub. The token decides what Orbit can reach.',
    setupUrl: 'https://github.com/settings/personal-access-tokens/new',
    fields: [{ name: 'token', label: 'Personal access token', help: '', secret: true }],
    build: ({ token = '' }) => ({
      name: 'github',
      server: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', auth: { type: 'token', header: 'Authorization', token } },
    }),
  },
  {
    id: 'tailscale',
    label: 'Tailscale',
    description: 'Devices, users and access rules of your tailnet.',
    setup: `Create an API access token in the Tailscale admin console. This runs ${TAILSCALE_PACKAGE} with npx. It is a community package that Tailscale does not make.`,
    setupUrl: 'https://login.tailscale.com/admin/settings/keys',
    fields: [{ name: 'apiKey', label: 'API access token', help: '', secret: true }],
    build: ({ apiKey = '' }) => ({
      name: 'tailscale',
      server: { type: 'stdio', command: 'npx', args: ['-y', TAILSCALE_PACKAGE], env: { TAILSCALE_PROFILE: 'core' }, secretEnv: { TAILSCALE_API_KEY: apiKey } },
    }),
  },
  {
    id: 'google-workspace',
    label: 'Google Workspace',
    description: 'Gmail, Drive or Calendar, through the servers that Google hosts. Each app signs in on its own.',
    setup: 'Create an OAuth client for a web application in the Google Cloud console and add the redirect address below to it.',
    setupUrl: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
    fields: [
      { name: 'service', label: 'App', help: '', secret: false, options: googleServices.map(({ value, label }) => ({ value, label })) },
      { name: 'clientId', label: 'Client ID', help: '', secret: false },
      { name: 'clientSecret', label: 'Client secret', help: '', secret: true },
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
];

export function valuesSchema({ fields }: Preset): z.ZodType<Record<string, string>> {
  const text = z.string().regex(/^[\x21-\x7e]{1,500}$/, 'must be one line without spaces');
  return z.strictObject(
    Object.fromEntries(fields.map(({ name, secret, options }) => [name, options ? z.enum(options.map(({ value }) => value)) : secret ? SecretText : text])),
  );
}
