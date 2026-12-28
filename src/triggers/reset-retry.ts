import type { Google } from '../google/tools.js';

const RESET_CODES = new Set(['ECONNRESET', 'UND_ERR_SOCKET']);

/** Node says "fetch failed" when the connection dropped before the response headers came, and "terminated" when it dropped while the body was coming. */
function droppedBeforeAnswer(error: unknown): boolean {
  if (!(error instanceof TypeError) || error.message !== 'fetch failed') return false;
  const { cause } = error;
  return typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' && RESET_CODES.has(cause.code);
}

/**
 * Asks once more for a read that lost its connection before Google answered, because the next try opens a new connection.
 * Anything else, like a refusal, a timeout, a stop or a second drop, goes on to the poller, which waits longer after each failure.
 * `isWanted` says whether anybody still wants the read, and is asked only when a drop is about to cost a second try:
 * a poll of a trigger that was paused, edited or removed meanwhile ends there, as it did before the second try existed.
 */
export function askAgainAfterReset(google: Google, signal: AbortSignal, isWanted: () => boolean): Google {
  return async (request) => {
    try {
      return await google(request);
    } catch (error) {
      if ((request.method ?? 'GET') !== 'GET' || signal.aborted || !droppedBeforeAnswer(error) || !isWanted()) throw error;
      return google(request);
    }
  };
}
