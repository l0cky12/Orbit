import { z } from 'zod';
import type { Secrets } from '../../secrets.js';
import { defineTool, type BuiltInTool } from '../../tools.js';
import type { DraftCards } from './cards.js';
import { Draft, MAX_RECIPIENTS, readyToSend } from './draft.js';

const NOTE = 'The user now sees this draft as a card, where they can edit, send or discard it. Nothing was sent, and you cannot send it. Do not say that it was sent.';

const Addresses = z.array(z.email()).max(MAX_RECIPIENTS);
const Input = z
  .strictObject({
    gmail: z
      .strictObject({
        account: z.string().optional().describe('The Gmail nickname or email the user specified. Leave this out to use their Gmail default. Ask if the account cannot be resolved.'),
        to: Addresses.min(1),
        cc: Addresses.default([]),
        bcc: Addresses.default([]),
        subject: z.string(),
        body: z.string().min(1).describe('Plain text'),
        threadId: z.string().optional().describe('The threadId of the conversation to reply in, from search_messages'),
      })
      .optional(),
    slack: z
      .strictObject({
        workspace: z.string().optional().describe('The Slack workspace ID or host, such as example.slack.com'),
        target: z.string().min(1).describe('A channel such as #team, a person such as @ana, or their Slack ID'),
        threadTs: z.string().optional().describe('The ts of the first message in the Slack thread'),
        body: z.string().min(1),
      })
      .optional(),
  })
  .refine(({ gmail, slack }) => (gmail === undefined) !== (slack === undefined), 'give either gmail or slack');

function draftFrom({ gmail, slack }: z.infer<typeof Input>, gmailAddress: (wanted?: string) => string): Draft {
  const draft = Draft.parse(
    slack
      ? { service: 'slack', threadTs: '', ...slack }
      : gmail && { service: 'gmail', threadId: '', ...gmail, account: gmailAddress(gmail.account), to: gmail.to.join(', '), cc: gmail.cc.join(', '), bcc: gmail.bcc.join(', ') },
  );
  readyToSend(draft);
  return draft;
}

/** It gets `create` alone, so that no input of the model can reach a send. */
export const draftTool = (create: DraftCards['create'], secrets: Pick<Secrets, 'mentionedIn'>, gmailAddress: (wanted?: string) => string): BuiltInTool =>
  defineTool({
    name: 'draft_external_message',
    description:
      'Draft an email (gmail) or a Slack message (slack) for the user to review. It appears in the chat as a card that the user can edit, send or discard. This tool never sends anything. Use it whenever the user wants to send a message to somebody, instead of a tool that sends at once.',
    schema: Input,
    access: 'safe',
    check: (input) => {
      if (secrets.mentionedIn(input).length > 0) throw new Error('a draft cannot contain a secret');
      draftFrom(input, gmailAddress);
    },
    run: async (input, { sessionId, callId }) => ({ status: 'ok', output: JSON.stringify({ draftCard: create(draftFrom(input, gmailAddress), { sessionId, callId }).id, note: NOTE }) }),
  });
