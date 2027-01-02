import type { AgentEvent, Session } from '../api/schema';
import { previewOf } from '../rooms/room';
import { isSpoken } from '../state/transcript';

export type Preview = { text: string; at: string };

/** One line without the signs that Markdown uses, because a list row shows plain text. */
export const plain = (text: string): string =>
  previewOf(
    text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
      .replace(/(\*\*|__|~~|`)/g, ''),
  );

/** The last thing that the Bot or the user said in the chat, and not in a voice call. */
export function lastSaid(events: readonly AgentEvent[]): Preview | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if ('turnId' in event && isSpoken(event.turnId)) continue;
    if (event.kind === 'assistant_message') {
      const text = plain(event.content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join(' '));
      if (text) return { text, at: event.at };
    }
    if (event.kind === 'turn_started' || event.kind === 'chat_pending') {
      const text = plain(event.text);
      const isUser = event.kind === 'chat_pending' ? !event.notice : !event.from;
      if (text) return { text: isUser ? `You: ${text}` : text, at: event.at };
    }
  }
  return null;
}

/** A long run of tools can push the last message far back, so a miss looks again with a longer reach. */
const REACHES = [40, 200];
type Saved = { lastSeq: number; preview: Preview | null };

/** Reads the end of each chat, and reads it again only after the chat has grown. */
export function createPreviews(events: (id: string, after: number) => Promise<readonly AgentEvent[]>) {
  const saved = new Map<string, Saved>();
  const read = async ({ id, lastSeq }: Pick<Session, 'id' | 'lastSeq'>): Promise<void> => {
    const known = saved.get(id);
    if (known?.lastSeq === lastSeq) return;
    for (const reach of REACHES) {
      const after = Math.max(0, lastSeq - reach);
      const preview = lastSaid(await events(id, after));
      if (preview || after === 0 || reach === REACHES.at(-1)) {
        saved.set(id, { lastSeq, preview: preview ?? known?.preview ?? null });
        return;
      }
    }
  };
  /** A chat that cannot be read keeps its row, without a preview. */
  return async (sessions: readonly Pick<Session, 'id' | 'lastSeq'>[]): Promise<ReadonlyMap<string, Preview>> => {
    await Promise.all(sessions.map((session) => read(session).catch(() => {})));
    return new Map(sessions.flatMap(({ id }) => {
      const preview = saved.get(id)?.preview;
      return preview ? [[id, preview] as const] : [];
    }));
  };
}
