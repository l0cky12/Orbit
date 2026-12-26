const EVENT_OPENING = /<(untrusted-event-[0-9a-f]+)>/g;

/**
 * Parts a message into what the user wrote and the outside event that came with it. agentd writes the event last and escapes every `<` in it.
 * So the last opening is the real one, also after a prompt that shows an example of one.
 */
export function splitEvent(md: string): { readonly text: string; readonly event: string | null } {
  const opening = [...md.matchAll(EVENT_OPENING)].at(-1);
  if (!opening) return { text: md, event: null };
  const closing = `</${opening[1]}>`;
  const start = opening.index + opening[0].length;
  const end = md.indexOf(closing, start);
  if (end === -1) return { text: md, event: null };
  return { text: md.slice(0, opening.index) + md.slice(end + closing.length), event: md.slice(start, end).trim() };
}
