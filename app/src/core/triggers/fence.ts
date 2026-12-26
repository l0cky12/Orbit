/** agentd puts what other people wrote inside this element, with every `<` escaped. So the last one is real, also after a prompt that shows an example of one. */
const UNTRUSTED_EVENT = /^([\s\S]*)<(untrusted-event-[0-9a-f]+)>\s*([\s\S]*?)\s*<\/\2>/;

/** Parts a message into what the user wrote and the outside event that came with it. */
export function splitEvent(md: string): { readonly text: string; readonly event: string | null } {
  const found = UNTRUSTED_EVENT.exec(md);
  return found ? { text: (found[1] ?? "") + md.slice(found[0].length), event: found[3] ?? "" } : { text: md, event: null };
}
