import { z } from 'zod';
import { ApiKeyValue } from '../api-keys.js';
import type { AppForm, AppFormHandler } from '../cards/vault-form/app-forms.js';
import { VaultFormProblem } from '../cards/vault-form/form.js';
import { errorMessage } from '../logger.js';
import type { Agent } from '../multi-agent/roster.js';
import { ModelName } from '../selection.js';
import { defineTool, type BuiltInTool } from '../tools.js';
import { CLOUDS, CloudId } from './byo-types.js';
import type { BoxProvider, MovedBots } from './moved-bots.js';
import { BoxName } from './types.js';

export const USE_CLOUD_COMPUTER = 'use_cloud_computer';
const PROVIDERS: Record<BoxProvider, string> = { anthropic: 'Anthropic', openai: 'OpenAI', xai: 'xAI', gemini: 'Gemini', openrouter: 'OpenRouter' };

const Move = z.strictObject({
  bot: z.string().trim().min(1).max(200).describe('The id of the Bot. Use your own id from read_settings for yourself.'),
  cloud: CloudId,
  computer: BoxName.describe('The name of the computer from list_computers'),
  provider: z.enum(['anthropic', 'openai', 'xai', 'gemini', 'openrouter']).describe('Whose model the Bot uses there. It needs an API key, because a subscription of a program on this computer does not work there.'),
  model: ModelName,
});
type Move = z.infer<typeof Move>;

export function moveTool(moved: MovedBots, bots: { resolve(wanted: string): Agent }): { tool: BuiltInTool; forms: [string, AppFormHandler][] } {
  const planOf = ({ bot, cloud, computer, provider, model }: Move) =>
    `moves ${bots.resolve(bot).name} to ${computer} on ${CLOUDS[cloud].label}, where it uses ${model} from ${PROVIDERS[provider]}`;

  const formOf = (input: Move): AppForm => ({
    title: `Move ${bots.resolve(input.bot).name} to ${input.computer}`,
    reason: `This ${planOf(input)}. It keeps working there while this computer is off. New messages and their files are kept on ${input.computer}. Your Vault, memories, skills, files and connected apps stay here.${input.cloud === 'fly' ? ' Fly.io then no longer lets the computer sleep, so it costs the full monthly price.' : ''}`,
    note: `Skydocked sends the key to ${input.computer} and keeps no copy here. The Bot does not see it, but whoever controls ${input.computer} can use it.`,
    button: 'Move',
    fields: [{ name: 'key', label: `${PROVIDERS[input.provider]} API key. Leave it empty if ${input.computer} has one.`, optional: true }],
  });

  const tool = defineTool({
    name: USE_CLOUD_COMPUTER,
    description: 'Move a Bot to a cloud computer of the user, so that its chat runs there and goes on while this computer is off. The user always sees a private form first, which also asks for the API key of the model there. Only when the user asks for this in their own message. Find the computer with list_computers. When the user names no model, take the one of the Bot from read_settings: for the provider claude-cli use anthropic, and for codex-cli use openai. Ask only when it has none. The user sees your choice in the form. No tool brings a Bot back: the user chooses Bring back in the menu of the Bot.',
    schema: Move,
    access: 'needs_approval',
    approvalReason: 'moves a Bot to a cloud computer',
    card: 'always',
    userOnly: true,
    check: (input) => void planOf(input),
    form: formOf,
    reasonFor: planOf,
    run: async (input) => {
      const bot = bots.resolve(input.bot);
      await moved.move(bot.id, { cloud: input.cloud, box: input.computer }, { provider: input.provider, model: input.model });
      return { status: 'ok', output: `${bot.name} is on ${input.computer} from its next message on. The user can bring it back from the menu of the Bot. Its rooms, voice calls and routines still run on this computer.` };
    },
  });

  const handler: AppFormHandler = {
    form: (input) => formOf(Move.parse(input)),
    accept: async (input, values) => {
      const { cloud, computer, provider } = Move.parse(input);
      const typed = values.get('key');
      const key = typed === undefined ? null : ApiKeyValue.safeParse(typed);
      if (key && !key.success) throw new VaultFormProblem('invalid', 'This is not an API key.');
      try {
        await moved.prepare({ cloud, box: computer }, provider, key && key.data);
      } catch (error) {
        throw new VaultFormProblem('invalid', `${computer} is not ready: ${errorMessage(error)}`);
      }
    },
  };
  return { tool, forms: [[USE_CLOUD_COMPUTER, handler]] };
}
