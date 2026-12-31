import { z } from 'zod';

type Probe = { url: string; headers(key: string): Record<string, string> };
type Preset = { label: string; keyName: string; otherNames?: string[]; keysPage: string; probe: Probe };

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

/** Each probe is a GET that changes nothing and costs nothing. */
const PRESETS = {
  anthropic: {
    label: 'Anthropic',
    keyName: 'ANTHROPIC_API_KEY',
    keysPage: 'https://platform.claude.com/settings/keys',
    probe: { url: 'https://api.anthropic.com/v1/models?limit=1', headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }) },
  },
  openai: { label: 'OpenAI', keyName: 'OPENAI_API_KEY', keysPage: 'https://platform.openai.com/api-keys', probe: { url: 'https://api.openai.com/v1/models', headers: bearer } },
  xai: { label: 'xAI', keyName: 'XAI_API_KEY', keysPage: 'https://console.x.ai', probe: { url: 'https://api.x.ai/v1/models', headers: bearer } },
  deepgram: {
    label: 'Deepgram',
    keyName: 'DEEPGRAM_API_KEY',
    keysPage: 'https://console.deepgram.com',
    probe: { url: 'https://api.deepgram.com/v1/projects', headers: (key) => ({ authorization: `Token ${key}` }) },
  },
  elevenlabs: {
    label: 'ElevenLabs',
    keyName: 'ELEVENLABS_API_KEY',
    otherNames: ['ELEVEN_API_KEY', 'XI_API_KEY'],
    keysPage: 'https://elevenlabs.io/app/settings/api-keys',
    probe: { url: 'https://api.elevenlabs.io/v1/user', headers: (key) => ({ 'xi-api-key': key }) },
  },
  stripe: {
    label: 'Stripe',
    keyName: 'STRIPE_SECRET_KEY',
    otherNames: ['STRIPE_API_KEY'],
    keysPage: 'https://dashboard.stripe.com/apikeys',
    probe: { url: 'https://api.stripe.com/v1/balance', headers: bearer },
  },
  fly: {
    label: 'Fly.io',
    keyName: 'FLY_API_TOKEN',
    otherNames: ['FLY_ACCESS_TOKEN'],
    keysPage: 'https://fly.io/tokens',
    probe: { url: 'https://api.machines.dev/v1/apps?org_slug=personal', headers: (key) => ({ authorization: key.startsWith('FlyV1 ') ? key : `Bearer ${key}` }) },
  },
  hetzner: {
    label: 'Hetzner',
    keyName: 'HCLOUD_TOKEN',
    otherNames: ['HETZNER_API_TOKEN', 'HETZNER_TOKEN'],
    keysPage: 'https://console.hetzner.cloud',
    probe: { url: 'https://api.hetzner.cloud/v1/locations', headers: bearer },
  },
  github: {
    label: 'GitHub',
    keyName: 'GITHUB_TOKEN',
    otherNames: ['GH_TOKEN', 'GITHUB_PAT'],
    keysPage: 'https://github.com/settings/tokens',
    probe: { url: 'https://api.github.com/rate_limit', headers: (key) => ({ ...bearer(key), 'user-agent': 'skydocked-agentd' }) },
  },
} satisfies Record<string, Preset>;

export const ProviderId = z.enum(Object.keys(PRESETS) as [keyof typeof PRESETS, ...(keyof typeof PRESETS)[]]);
export type ProviderId = z.infer<typeof ProviderId>;

const all: [ProviderId, Preset][] = ProviderId.options.map((id) => [id, PRESETS[id]]);
export const presetList = all.map(([id, { label, keyName, keysPage }]) => ({ id, label, keyName, keysPage }));
export const providerNamed = (keyName: string): ProviderId | null => all.find(([, preset]) => preset.keyName === keyName || preset.otherNames?.includes(keyName))?.[0] ?? null;

const TEST_MS = 10_000;
export type KeyTest = { result: 'works' | 'refused' | 'unknown'; message: string };

/** The answer never holds the key or the text of the provider, which can repeat a part of the key. */
export async function testKey(provider: ProviderId, key: string, send: typeof fetch = fetch): Promise<KeyTest> {
  const { label, probe } = PRESETS[provider];
  let response: Response;
  let body: string;
  try {
    response = await send(probe.url, { headers: probe.headers(key.trim()), redirect: 'error', signal: AbortSignal.timeout(TEST_MS) });
    body = await response.text();
  } catch {
    return { result: 'unknown', message: `Could not reach ${label}. Check the internet connection and try again.` };
  }
  if (response.ok) return { result: 'works', message: `${label} accepted this key.` };
  if (response.status === 429) return { result: 'unknown', message: `${label} is limiting requests right now. Try again in a minute.` };
  if (body.includes('missing_permissions')) return { result: 'works', message: `${label} accepted this key. It has limited permissions.` };
  if (response.status === 403) return { result: 'unknown', message: `${label} did not allow this check. The key may still work for what it is allowed to do.` };
  if (response.status === 401 || /incorrect api key|invalid api key/i.test(body)) return { result: 'refused', message: `${label} refused this key. Copy it again, or make a new one.` };
  return { result: 'unknown', message: `${label} answered with error ${response.status}, so Skydocked can't tell if this key works.` };
}
