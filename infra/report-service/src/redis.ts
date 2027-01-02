import { z } from 'zod';
import { RequestError } from './errors';

const TIMEOUT_MS = 5_000;
const Replies = z.array(z.object({ result: z.union([z.string(), z.number(), z.null()]) }));

export type Command = (string | number)[];
export type Reply = string | number | null;

/** Upstash Redis over HTTP. The commands of one call run together, and no other client can run one in between. */
export class Redis {
  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  async run(...commands: Command[]): Promise<Reply[]> {
    const response = await fetch(`${this.url.replace(/\/$/, '')}/multi-exec`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(commands),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    const replies = response?.ok ? Replies.safeParse(await response.json().catch(() => null)) : null;
    // The body of an error can repeat a command, and a command can hold a log, so only the code is thrown.
    if (!replies?.success || replies.data.length !== commands.length) throw new RequestError(503, 'storage_unavailable');
    return replies.data.map(({ result }) => result);
  }
}
