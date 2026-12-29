import { SlackRefusal } from '../../connectors/slack/api.js';
import type { DraftWorkspace, SlackApps, SlackDestination } from '../../connectors/slack/apps.js';
import { GoogleRequestFailed, GoogleSignInFailed, type GoogleApps } from '../../google/apps.js';
import { composeMail, newestInThread, postMail, type Google } from '../../google/tools.js';
import { errorMessage } from '../../logger.js';
import { ConnectorProblem } from '../../mcp/connectors.js';
import type { Mail, SlackMessage } from './draft.js';

/** The message certainly did not leave. After any other error of a connector, nobody knows. */
export class NotSent extends Error {}

export type GmailReceipt = { id: string; threadId: string; accountId: string; email: string; generation: string };
export type PreparedSlackDraft = { destination: SlackDestination; post(): Promise<string> };
export type DraftConnectors = {
  gmail: (message: Mail, signal: AbortSignal) => Promise<GmailReceipt | void>;
  slack: { workspaces(): DraftWorkspace[]; prepare(message: SlackMessage, signal: AbortSignal): Promise<PreparedSlackDraft> };
};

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

export const sendWithGmail = (google: GoogleApps): DraftConnectors['gmail'] => async ({ account: wanted, threadId, to, cc, bcc, subject, body }, signal) => {
  const account = accountFor(google, wanted);
  const connection = google.connection('gmail', account.email);
  const notSent = (error: unknown): never => {
    if (error instanceof GoogleSignInFailed) throw new NotSent(`Skydocked cannot use ${account.email} right now (${error.reason.replace(/\.$/, '')}). Check it in Connect apps, then send again.`, { cause: error });
    throw new NotSent(neverConnected(error) ? 'Skydocked could not reach Gmail. Check the internet connection, then send again.' : errorMessage(error), { cause: error });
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
  const sent = await deliverGmail(mail, requests).catch((error: unknown) => {
    if (error instanceof NotSent) return notSent(error.cause);
    throw error;
  });
  if (connection?.id === account.id) return { ...sent, accountId: account.id, email: account.email, generation: connection.generation };
};

export function deliverGmail(mail: Awaited<ReturnType<typeof composeMail>>, requests: Google) {
  return postMail(mail, requests).catch((error: unknown) => {
    const isRefused = error instanceof GoogleSignInFailed || (error instanceof GoogleRequestFailed && error.status < 500);
    if (isRefused || neverConnected(error)) throw new NotSent(errorMessage(error), { cause: error });
    throw error;
  });
}

const SLACK_NOT_SENT = new Set(['channel_not_found', 'not_in_channel', 'is_archived', 'thread_not_found', 'restricted_action', 'msg_too_long', 'no_text', 'ratelimited']);

export const sendWithSlack = (slack: SlackApps): DraftConnectors['slack'] => ({
  workspaces: slack.draftWorkspaces,
  async prepare(message, signal) {
    const { destination, post } = await slack.prepareDraft(message, signal);
    return {
      destination,
      post: () => post().catch((error: unknown) => {
        if (error instanceof ConnectorProblem || neverConnected(error) || (error instanceof SlackRefusal && (error.isFinal || SLACK_NOT_SENT.has(error.code)))) {
          throw new NotSent(errorMessage(error), { cause: error });
        }
        throw error;
      }),
    };
  },
});
