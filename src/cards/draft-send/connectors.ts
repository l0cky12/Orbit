import { GoogleRequestFailed, GoogleSignInFailed, type GoogleApps } from '../../google/apps.js';
import { composeMail, newestInThread, postMail } from '../../google/tools.js';
import { errorMessage } from '../../logger.js';
import type { Mail, SlackMessage } from './draft.js';

/** The message certainly did not leave. After any other error of a connector, nobody knows. */
export class NotSent extends Error {}

export type Deliver<Message> = (message: Message, signal: AbortSignal) => Promise<void>;
export type DraftConnectors = { gmail: Deliver<Mail>; slack: Deliver<SlackMessage> };

const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
const neverConnected = (error: unknown) => {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && NEVER_CONNECTED.has(String(cause.code));
};

function accountFor(google: GoogleApps, wanted: string) {
  const { configured, services } = google.overview();
  const accounts = services.find(({ id }) => id === 'gmail')?.accounts ?? [];
  if (!configured || accounts.length === 0) throw new NotSent('Gmail is not connected. Connect it in Connect apps, then send again.');
  const emails = accounts.map(({ email }) => email).join(', ');
  const account = wanted === '' && accounts.length === 1 ? accounts[0] : accounts.find(({ email }) => email.toLowerCase() === wanted.toLowerCase());
  if (account) return account;
  throw new NotSent(wanted === '' ? `Several Gmail accounts are connected. Write the one to use in From: ${emails}.` : `${wanted} is not connected to Gmail. Connected: ${emails}.`);
}

export const sendWithGmail = (google: GoogleApps): Deliver<Mail> => async ({ account: wanted, threadId, to, cc, bcc, subject, body }, signal) => {
  const account = accountFor(google, wanted);
  const notSent = (error: unknown): never => {
    if (error instanceof GoogleSignInFailed) throw new NotSent(`Orbit cannot use ${account.email} right now (${error.reason.replace(/\.$/, '')}). Check it in Connect apps, then send again.`, { cause: error });
    throw new NotSent(neverConnected(error) ? 'Orbit could not reach Gmail. Check the internet connection, then send again.' : errorMessage(error), { cause: error });
  };
  const noThread = (error: unknown): never => {
    if (error instanceof GoogleRequestFailed && error.status === 404) throw new Error(`${account.email} does not have the conversation to reply to. Remove the reply or change From, then send again.`);
    throw error;
  };
  const prepare = async () => {
    const requests = await google.signedIn('gmail', account.id, signal);
    const replyTo = threadId === '' ? undefined : await newestInThread(threadId, requests).catch(noThread);
    return { requests, mail: await composeMail({ to, cc, bcc, subject, body, replyTo }, requests) };
  };
  const { requests, mail } = await prepare().catch(notSent);
  await postMail(mail, requests).catch((error: unknown) => {
    const isRefused = error instanceof GoogleSignInFailed || (error instanceof GoogleRequestFailed && error.status < 500);
    if (isRefused || neverConnected(error)) return notSent(error);
    throw error;
  });
};

export const slackNotConnected: Deliver<SlackMessage> = async () => {
  throw new NotSent('Slack is not connected to draft cards yet, so Orbit cannot send this message from here. If you connected a Slack workspace, ask the Bot to post it with its Slack tool.');
};
