/** agentd puts what other people wrote inside this element. The name is random, so the text inside cannot end it. */
const UNTRUSTED_EVENT = /<(untrusted-event-[0-9a-f]+)>([\s\S]*?)<\/\1>/;

/** Parts a message into what the user wrote and the outside event that came with it. */
export function splitEvent(md: string): { readonly text: string; readonly event: string | null } {
  const found = UNTRUSTED_EVENT.exec(md);
  return found ? { text: md.replace(found[0], () => ""), event: (found[2] ?? "").trim() } : { text: md, event: null };
}
