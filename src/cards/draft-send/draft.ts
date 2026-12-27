import { z } from 'zod';

export const MAX_RECIPIENTS = 50;
const MAX_MAIL_CHARS = 200_000;
const MAX_SLACK_CHARS = 40_000;

const Line = z.string().max(5_000).regex(/^[^\r\n]*$/, 'must be one line');

/** A half-typed address is fine here, because only `readyToSend` decides what may leave. */
const GmailDraft = z.strictObject({
  service: z.literal('gmail'),
  account: Line,
  to: Line,
  cc: Line,
  bcc: Line,
  subject: Line,
  body: z.string().max(MAX_MAIL_CHARS),
  threadId: Line,
});
const SlackDraft = z.strictObject({ service: z.literal('slack'), workspace: Line.optional(), target: Line, threadTs: Line, body: z.string().max(MAX_SLACK_CHARS) });
export const Draft = z.discriminatedUnion('service', [GmailDraft, SlackDraft]);
export type Draft = z.infer<typeof Draft>;

export type Mail = { service: 'gmail'; account: string; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; threadId: string };
export type SlackMessage = { service: 'slack'; workspace: string; target: string; threadTs: string; body: string };

export class DraftCardProblem extends Error {
  readonly kind: 'missing' | 'invalid' | 'outdated';
  constructor(kind: DraftCardProblem['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

const refuse = (message: string): never => {
  throw new DraftCardProblem('invalid', message);
};

const isEmail = (text: string) => z.email().safeParse(text).success;

function addressesIn(field: string, text: string): string[] {
  const addresses = text.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  const wrong = addresses.find((address) => !isEmail(address));
  if (wrong !== undefined) refuse(`${field}: “${wrong}” is not an email address.`);
  if (addresses.length > MAX_RECIPIENTS) refuse(`${field}: use at most ${MAX_RECIPIENTS} addresses.`);
  return addresses;
}

function readyMail(draft: z.infer<typeof GmailDraft>): Mail {
  const account = draft.account.trim();
  const threadId = draft.threadId.trim();
  const mail = { ...draft, account, threadId, to: addressesIn('To', draft.to), cc: addressesIn('Cc', draft.cc), bcc: addressesIn('Bcc', draft.bcc) };
  if (mail.to.length === 0) refuse('To: add at least one email address.');
  if (account !== '' && !isEmail(account)) refuse(`From: “${account}” is not an email address.`);
  if (!/^[\w-]{0,200}$/.test(threadId)) refuse('The ID of the thread to reply to is not valid.');
  return mail;
}

function readySlack(draft: z.infer<typeof SlackDraft>): SlackMessage {
  const target = draft.target.trim();
  const threadTs = draft.threadTs.trim();
  if (target === '') refuse('To: add a Slack channel or person.');
  if (!/^[#@]?[\p{L}\p{N}._-]{1,80}$/u.test(target)) refuse(`To: “${target}” is not a Slack channel or person.`);
  if (!/^(\d{1,12}\.\d{1,9})?$/.test(threadTs)) refuse('The Slack thread to reply to is not valid.');
  return { ...draft, workspace: draft.workspace?.trim() ?? '', target, threadTs };
}

export function readyToSend(draft: z.infer<typeof SlackDraft>): SlackMessage;
export function readyToSend(draft: Draft): Mail | SlackMessage;
export function readyToSend(draft: Draft): Mail | SlackMessage {
  if (draft.body.trim() === '') refuse('Write a message first.');
  return draft.service === 'gmail' ? readyMail(draft) : readySlack(draft);
}
