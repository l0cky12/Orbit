import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { guarded, sendWithoutRedirect, withTimeLimit } from '../../mcp/fetch.js';
import { checkBeforeSend } from '../../mcp.js';

export const SLACK_API = 'https://slack.com/api';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_AFTER_MS = 30_000;

const REFUSALS: Record<string, string> = {
  invalid_auth: 'Slack does not accept this token.',
  not_authed: 'Slack does not accept this token.',
  account_inactive: 'The Slack app was removed from this workspace.',
  token_revoked: 'This token was revoked in Slack.',
  token_expired: 'This token has expired.',
  not_allowed_token_type: 'Slack does not take this kind of token here.',
  missing_scope: 'The Slack app lacks a permission that this needs.',
  channel_not_found: 'Slack finds no such channel, or the app is not a member of it.',
  not_in_channel: 'The Slack app is not a member of this channel. Invite it there first.',
  is_archived: 'This channel is archived.',
  unknown_form: 'Slack answered in a form that Skydocked does not know.',
};
const FINAL = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'not_allowed_token_type', 'missing_scope']);
const FOR_NOW = new Set(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout', 'ratelimited']);

export class SlackRefusal extends Error {
  /** Asking again cannot help until somebody changes the token or the app. */
  readonly isFinal: boolean;
  /** The same request can work a little later. */
  readonly isForNow: boolean;
  constructor(readonly code: string, needed?: string) {
    super(`${REFUSALS[code] ?? `Slack refused the request (${code}).`}${needed ? ` It needs ${needed}.` : ''}`);
    this.isFinal = FINAL.has(code);
    this.isForNow = FOR_NOW.has(code);
  }
}

const Answer = z.looseObject({ ok: z.boolean(), error: z.string().regex(/^\w{1,80}$/).catch('unknown_error').optional(), needed: z.string().regex(/^[\w:.,-]{1,200}$/).optional().catch(undefined) });

type Params = Record<string, string | number | boolean | undefined>;
export type AskSlack = <T>(method: string, params: Params, schema: z.ZodType<T>) => Promise<T>;

export class SlackApi {
  readonly #base: string;
  readonly #closing: AbortSignal;

  constructor(base: string, closing: AbortSignal) {
    this.#base = base;
    this.#closing = closing;
  }

  as(token: string, signal: AbortSignal = this.#closing, { retryRateLimit = true } = {}): AskSlack {
    return (method, params, schema) => this.#ask(token, AbortSignal.any([signal, this.#closing]), method, params, schema, retryRateLimit);
  }

  async #ask<T>(token: string, signal: AbortSignal, method: string, params: Params, schema: z.ZodType<T>, retryRateLimit: boolean): Promise<T> {
    const given = Object.entries(params).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)] as [string, string]]));
    const init = { method: 'POST', signal, headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams(given) };
    const send = (url: string | URL, request?: RequestInit) => {
      checkBeforeSend();
      return fetch(url, request);
    };
    for (let attempt = 1; ; attempt++) {
      const response = guarded(await sendWithoutRedirect(send, `${this.#base}/${method}`, withTimeLimit(init, REQUEST_TIMEOUT_MS)));
      const waitMs = Number(response.headers.get('retry-after') ?? 1) * 1_000;
      if (response.status === 429 && !retryRateLimit) {
        await response.body?.cancel();
        throw new SlackRefusal('ratelimited');
      }
      if (response.status === 429 && attempt < MAX_ATTEMPTS && waitMs <= MAX_RETRY_AFTER_MS) {
        await response.body?.cancel();
        await sleep(waitMs, undefined, { signal });
        continue;
      }
      if (!response.ok) throw new Error(`Slack answered ${response.status} to ${method}`);
      const answer = Answer.parse(await response.json());
      if (!answer.ok) throw new SlackRefusal(answer.error ?? 'unknown_error', answer.needed);
      const result = schema.safeParse(answer);
      if (!result.success) throw new SlackRefusal('unknown_form');
      return result.data;
    }
  }
}
