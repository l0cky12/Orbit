import type { Memory, MemorySource } from '../api/schema';

type Bot = { id: string; name: string; sessionId: string };
export type Shown = { text: string; open?: { pathname: '/chat/[id]' | '/room/[id]'; id: string } };

const KINDS: Record<string, string> = { guess: 'a guess', web: 'from a web page', file: 'from a file', message: 'from an email, message or app' };
const day = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Who reads a fact and how long it holds. An older daemon does not say, so nothing is shown. */
export function readersOf({ scope, applies, endsOn, kind }: Memory, bots: readonly Bot[]): string {
  const readers = scope === undefined ? '' : scope === null ? 'All your Bots' : `Only ${bots.find(({ id }) => id === scope)?.name ?? 'a deleted Bot'}`;
  return [readers, applies && `only for ${applies}`, endsOn && `until ${day(`${endsOn}T12:00:00`)}`, kind && KINDS[kind]].filter(Boolean).join(' · ');
}

/** The newest place a fact comes from, and the chat to open for it. */
export function sourceOf(id: number, sources: readonly MemorySource[], bots: readonly Bot[]): Shown | null {
  const source = sources.filter(({ memoryId }) => memoryId === id).at(-1);
  if (!source) return null;
  const at = day(source.saidAt ?? source.createdAt);
  if (source.typed) return { text: `Added by you, ${at}` };
  const name = source.savedBy === null ? 'A Bot' : (bots.find((bot) => bot.id === source.savedBy)?.name ?? 'A deleted Bot');
  const from = source.kind === 'web' || source.kind === 'file' ? (source.place ?? `a ${source.kind === 'web' ? 'web page' : 'file'}`) : source.kind === 'message' ? 'an email, message or app' : source.from === 'routine' ? 'a routine' : source.open?.kind === 'room' ? 'a room' : 'your chat';
  const { open } = source;
  const chat = open?.kind === 'chat' ? bots.find((bot) => bot.id === open.botId)?.sessionId : undefined;
  const target = open?.kind === 'room' ? ({ pathname: '/room/[id]', id: open.roomId } as const) : chat !== undefined ? ({ pathname: '/chat/[id]', id: chat } as const) : undefined;
  return { text: `${name}, from ${from}, ${at}${target || source.from ? '' : '. The chat is no longer available'}`, ...(target && { open: target }) };
}
