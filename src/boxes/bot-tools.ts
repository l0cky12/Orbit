import { z } from 'zod';
import type { AppForm, AppFormHandler } from '../cards/vault-form/app-forms.js';
import { VaultFormProblem } from '../cards/vault-form/form.js';
import { defineTool, type BuiltInTool } from '../tools.js';
import { CloudToken, type ByoBoxes } from './byo-boxes.js';
import { ByoError, CLOUDS, CloudId, type ByoBox } from './byo-types.js';
import { BoxName } from './types.js';

const ONLY = 'Only when the user asks for this in their own message.';
const Connect = z.strictObject({ cloud: CloudId });
const Create = z.strictObject({ cloud: CloudId, name: BoxName, region: z.string().max(20), size: z.string().max(20) });
const TAILSCALE_KEY = z.string().max(200).regex(/^tskey-auth-[A-Za-z0-9-]+$/);

const saysNothingAbout = 'Skydocked keeps it in the keychain of this computer. The Bot learns only whether it works.';

function connectForm({ cloud }: z.infer<typeof Connect>): AppForm {
  const { label, tokenHelp } = CLOUDS[cloud];
  return { title: `Connect ${label}`, reason: tokenHelp, note: `If a key for ${label} is saved already, this one replaces it. ${saysNothingAbout}`, button: 'Connect', fields: [{ name: 'token', label: `${label} API token` }] };
}

/** Throws when the region or the size is not on the list, so the card always shows a real price. */
function planOf({ cloud: id, name, region, size }: z.infer<typeof Create>): string {
  const cloud = CLOUDS[id];
  const place = cloud.regions.find((each) => each.id === region);
  const kind = cloud.sizes.find((each) => each.id === size);
  if (!place) throw new Error(`${cloud.label} has the regions ${cloud.regions.map((each) => each.id).join(', ')}`);
  if (!kind) throw new Error(`${cloud.label} has the sizes ${cloud.sizes.map((each) => each.id).join(', ')}`);
  return `creates the computer ${name} on ${cloud.label} in ${place.label}: ${kind.label}. It costs ${kind.price}. ${cloud.stoppedCost}`;
}

function createForm(input: z.infer<typeof Create>): AppForm | null {
  if (!CLOUDS[input.cloud].needsTailscaleKey) return null;
  const plan = planOf(input);
  return {
    title: `Create ${input.name} on ${CLOUDS[input.cloud].label}`,
    reason: `This ${plan}`,
    note: 'The computer uses this key once to join your tailnet. Skydocked does not keep it, and the Bot does not see it.',
    button: 'Create and pay',
    fields: [{ name: 'tailscaleKey', label: 'Tailscale auth key' }],
  };
}

const seen = ({ name, state, region, size }: ByoBox) => ({ name, state, region, size });

export function computerTools(boxes: ByoBoxes): { tools: BuiltInTool[]; forms: Map<string, AppFormHandler> } {
  const tailscaleKeys = new Map<string, string>();
  const keyOf = ({ sessionId, callId }: { sessionId: string; callId: string }) => `${sessionId}/${callId}`;

  const tools = [
    defineTool({
      name: 'list_computers',
      description: 'List the cloud accounts of the user, whether each is connected, the computers in them, and the regions, sizes and prices for a new one. It shows no key and no account name.',
      schema: z.strictObject({}),
      access: 'safe',
      run: async () => {
        const clouds = (await boxes.overview()).map(({ id, label, status, regions, sizes, stoppedCost }) => ({
          cloud: id, label, status: status.state === 'ready' ? 'connected' : status.state, ...(status.state === 'ready' && { computers: status.boxes.map(seen) }), regions, sizes, stoppedCost,
        }));
        return { status: 'ok', output: JSON.stringify(clouds) };
      },
    }),
    defineTool({
      name: 'connect_cloud',
      description: `Connect the cloud account of the user, or replace its key. Skydocked shows the user a private form for the key and checks it. You never see the key. Never ask for one in the chat. ${ONLY}`,
      schema: Connect,
      access: 'needs_approval',
      approvalReason: 'connects a cloud account',
      card: 'always',
      userOnly: true,
      form: connectForm,
      reasonFor: ({ cloud }) => `connects your ${CLOUDS[cloud].label} account`,
      run: async ({ cloud }) => {
        const view = (await boxes.overview()).find(({ id }) => id === cloud);
        if (view?.status.state !== 'ready') return { status: 'error', output: `${CLOUDS[cloud].label} is not connected.` };
        return { status: 'ok', output: `${view.label} is connected. Its computers: ${JSON.stringify(view.status.boxes.map(seen))}` };
      },
    }),
    defineTool({
      name: 'create_cloud_computer',
      description: `Create a computer in a connected cloud account of the user. It costs money, and the user always sees a card with the price first. Choose the region and the size from list_computers, and tell the user the price. ${ONLY}`,
      schema: Create,
      access: 'needs_approval',
      approvalReason: 'creates a computer that costs money',
      card: 'always',
      userOnly: true,
      form: createForm,
      check: (input) => void planOf(input),
      reasonFor: planOf,
      run: async ({ cloud, ...spec }, call) => {
        const key = keyOf(call);
        const tailscaleKey = tailscaleKeys.get(key);
        tailscaleKeys.delete(key);
        if (CLOUDS[cloud].needsTailscaleKey && tailscaleKey === undefined) throw new Error('Skydocked restarted before it used the Tailscale key, and it does not keep one. Nothing was created. Ask again.');
        const box = await boxes.create(cloud, { ...spec, ...(tailscaleKey !== undefined && { tailscaleKey }) });
        return { status: 'ok', output: `Created ${JSON.stringify(seen(box))}. A new computer can need a few minutes. ${CLOUDS[cloud].connectHelp}` };
      },
    }),
  ];

  const forms = new Map<string, AppFormHandler>([
    ['connect_cloud', {
      form: (input) => connectForm(Connect.parse(input)),
      accept: async (input, values) => {
        const { cloud } = Connect.parse(input);
        const token = CloudToken.safeParse(values.get('token'));
        if (!token.success) throw new VaultFormProblem('invalid', `The key ${token.error.issues[0]?.message ?? 'is not valid'}.`);
        try {
          await boxes.saveToken(cloud, token.data);
        } catch (error) {
          throw error instanceof ByoError ? new VaultFormProblem('invalid', error.message) : error;
        }
      },
    }],
    ['create_cloud_computer', {
      form: (input) => createForm(Create.parse(input)),
      accept: async (_, values, call) => {
        const key = TAILSCALE_KEY.safeParse(values.get('tailscaleKey'));
        if (!key.success) throw new VaultFormProblem('invalid', 'This is not a Tailscale auth key. It starts with tskey-auth-.');
        tailscaleKeys.set(keyOf(call), key.data);
      },
    }],
  ]);
  return { tools, forms };
}
