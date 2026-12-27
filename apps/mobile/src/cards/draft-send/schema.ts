import { z } from 'zod';

const GmailDraft = z.object({
  service: z.literal('gmail'),
  account: z.string(),
  to: z.string(),
  cc: z.string(),
  bcc: z.string(),
  subject: z.string(),
  body: z.string(),
  threadId: z.string(),
});
const SlackDraft = z.object({ service: z.literal('slack'), workspace: z.string().optional(), target: z.string(), threadTs: z.string(), body: z.string() });
const Draft = z.discriminatedUnion('service', [GmailDraft, SlackDraft]);
export type GmailDraft = z.infer<typeof GmailDraft>;
export type SlackDraft = z.infer<typeof SlackDraft>;
export type Draft = z.infer<typeof Draft>;
export type Changes = Partial<Omit<GmailDraft & Omit<SlackDraft, 'service'>, 'service'>>;

const DraftWorkspace = z.object({ id: z.string(), name: z.string(), host: z.string() });

const DraftCard = z.object({
  id: z.string(),
  draft: Draft,
  state: z.enum(['pending', 'sending', 'sent', 'discarded', 'failed']),
  revision: z.number(),
  error: z.string().nullable(),
  unconfirmed: z.boolean(),
  sentAt: z.string().nullable(),
  slackWorkspaces: z.array(DraftWorkspace).optional(),
  slackDelivery: z.object({ workspace: DraftWorkspace, channel: z.object({ id: z.string(), name: z.string() }), messageTs: z.string().nullable(), url: z.url({ protocol: /^https$/ }) }).optional(),
});
export type DraftCard = z.infer<typeof DraftCard>;
export const DraftCardAnswer = z.object({ card: DraftCard });

export const isOpen = ({ state }: DraftCard) => state === 'pending' || state === 'failed';

const MADE = /^\{"draftCard":"([\da-f-]{36})"/;

export const draftCardOf = ({ tool, state, output }: { tool: string; state: string; output: string }): string | undefined =>
  tool === 'draft_external_message' && state === 'ok' ? MADE.exec(output)?.[1] : undefined;
