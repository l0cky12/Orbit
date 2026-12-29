import { z } from 'zod';
import { renderText } from '../output.js';
import type { Secrets } from '../secrets.js';
import { defineTool, type BuiltInTool, type ToolOutput } from '../tools.js';
import type { Orchestrator } from './orchestrator.js';

const BotDesign = z.strictObject({
  name: z.string().trim().min(1).max(40).regex(/^[^\r\n\0]+$/),
  about: z.string().trim().min(1).max(400).regex(/^[^\0]+$/),
  instructions: z.string().trim().min(1).max(4000).regex(/^[^\0]+$/),
});
export type BotDesign = z.infer<typeof BotDesign>;

const Text = z.string().trim().min(1).max(20_000);
const Bot = z.string().min(1).max(200).describe('The id or the name of a Bot. list_teammates shows them.');
const Worker = z.string().min(1).max(100).describe('The id that spawn_subagent returned');

export function orchestrationTools(team: Orchestrator, { outputLimitBytes, secrets }: { outputLimitBytes: number; secrets: Secrets }): BuiltInTool[] {
  const ok = (output: string): ToolOutput => ({ status: 'ok', output: renderText(output, outputLimitBytes, secrets) });
  return [
    defineTool({
      name: 'create_bot',
      description: 'Create a permanent Skydocked bot with its own chat. Use only when the user explicitly asks to create a bot, including after a draft. For ideas, drafts or review only, do not call this tool. Supply a short name, a one-sentence description and complete instructions. This does not connect apps, schedule work or send messages.',
      schema: BotDesign,
      access: 'needs_approval',
      approvalReason: 'adds a bot with saved instructions',
      check: (design) => {
        if (secrets.mentionedIn(design).length) throw new Error('Leave saved secrets out of bot designs.');
      },
      run: async (design, { sessionId }) => ok(team.createBot(sessionId, design)),
    }),
    defineTool({
      name: 'list_teammates',
      description: "List the user's other Bots with their ids.",
      schema: z.strictObject({}),
      access: 'safe',
      run: async (_, { sessionId }) => ok(team.teammatesOf(sessionId).map(({ id, name }) => JSON.stringify({ id, name })).join('\n') || 'you have no teammates'),
    }),
    defineTool({
      name: 'send_to_agent',
      description:
        'Send a message to another Bot of the user. It returns at once and does not wait for an answer. Say what you need and give the context, because the other Bot does not see this conversation. Read its transcript first if you do not know what it is doing.',
      schema: z.strictObject({
        to: Bot,
        message: Text,
        priority: z.boolean().default(false).describe('true wakes the Bot, so it starts on the message now. false leaves the message for its next turn.'),
      }),
      access: 'safe',
      run: async ({ to, message, priority }, { sessionId, callId }) => ok(team.sendToAgent({ fromSession: sessionId, callId, to, text: message, priority })),
    }),
    defineTool({
      name: 'read_transcript',
      description: 'Read what another Bot and the user said lately, without telling that Bot. Tool arguments, tool output and credentials are left out.',
      schema: z.strictObject({ agent: Bot, limit: z.number().int().min(1).max(100).default(30).describe('How many entries, counted from the newest') }),
      access: 'safe',
      run: async ({ agent, limit }, { sessionId, factOrigins }) => {
        const output = team.readTranscript(sessionId, agent, limit);
        const google = factOrigins?.isGoogle(team.roster.resolve(agent).sessionId);
        return { ...ok(output), ...(google && { google: true as const }) };
      },
    }),
    defineTool({
      name: 'spawn_subagent',
      description:
        'Start a background worker for research or a long task, and go on without waiting. The worker has your tools and memory but does not see this conversation, so put all it needs into the task. You are told when it ends, so do not check on it again and again.',
      schema: z.strictObject({ title: z.string().trim().min(1).max(80).describe('A few words that the user sees'), task: Text }),
      access: 'safe',
      run: async ({ title, task }, { sessionId, callId }) => {
        const id = team.subagents.spawn({ parentSession: sessionId, callId, title, task });
        return ok(`started worker ${id}`);
      },
    }),
    defineTool({
      name: 'check_subagent',
      description: 'See whether a background worker is running, completed, failed or stopped, and its result when it has ended.',
      schema: z.strictObject({ id: Worker }),
      access: 'safe',
      run: async ({ id }, { sessionId }) => {
        const { title, status, activity, approvals, result } = team.subagents.view(id, sessionId);
        const now = approvals.length > 0 ? `It waits for the user to approve ${approvals.map(({ tool }) => tool).join(', ')}.` : activity;
        return ok([`${title}: ${status}`, status === 'running' ? now : result].filter(Boolean).join('\n\n'));
      },
    }),
    defineTool({
      name: 'message_subagent',
      description: 'Give a running background worker new instructions. It reads them before its next step.',
      schema: z.strictObject({ id: Worker, message: Text }),
      access: 'safe',
      run: async ({ id, message }, { sessionId, callId }) => {
        team.subagents.steer({ id, parentSession: sessionId, callId, text: message });
        return ok('sent');
      },
    }),
    defineTool({
      name: 'stop_subagent',
      description: 'Stop a background worker. A worker that has already ended stays as it is.',
      schema: z.strictObject({ id: Worker }),
      access: 'safe',
      run: async ({ id }, { sessionId }) => {
        const before = team.subagents.view(id, sessionId);
        const { status } = await team.subagents.stop(id, 'parent', sessionId);
        return ok(before.status === 'running' ? `the worker is ${status}` : `the worker had already ended: ${status}`);
      },
    }),
  ];
}
