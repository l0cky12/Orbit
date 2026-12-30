/** Only user requests and short, visible result excerpts are candidates. No tool arguments. */
export type Topic = { session: string; turnId: string; request: string; answer: string; active: boolean };
export type Clarification = { text: string; stop: boolean; choices: string[]; prompt?: string; labels?: string[] };
export type Route = { stop: boolean; target?: Topic; notice?: string; clarify?: Clarification; instruction?: string };

const ignored = new Set(
  'the my in at to for all and of on please from that it thi those these them one task job search find stop cancel with what about you can do now just me again your continue'.split(
    ' ',
  ),
);
const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.map((word) => word.replace(/s$/, ''))
      .filter((word) => word.length > 1 && !ignored.has(word)),
  );

function resolveChoice(text: string, topics: Topic[], question: Clarification) {
  const letter = /^([abc])[.!]?$/i.exec(text)?.[1]?.toLowerCase();
  if (letter) return topics.find((t) => t.turnId === question.choices['abc'.indexOf(letter)]);
  const ordinal = /^(?:the )?(first|second|third|1|2|3)(?: one)?[.!]?$/i.exec(text)?.[1]?.toLowerCase();
  if (ordinal) {
    const index = ['first', 'second', 'third'].indexOf(ordinal);
    const id = question.choices[index === -1 ? Number(ordinal) - 1 : index];
    return topics.find((t) => t.turnId === id);
  }
  const terms = [...words(text)];
  if (!terms.length || terms.length > 5 || /[?\n]/.test(text)) return;
  const candidates = topics.filter((t) => question.choices.includes(t.turnId) && terms.every((term) => words(t.request).has(term)));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function routeChat(text: string, getTopics: () => Topic[], explicit?: Topic, question?: Clarification): Route {
  const stop = /^(?:please\s+)?(?:stop|cancel)(?:\s|[.!?]|$)/i.test(text);
  if (explicit) return { target: explicit, stop };
  if (question) {
    const target = resolveChoice(text, getTopics(), question);
    if (target) return { target, stop: question.stop, instruction: question.text };
  }
  const reference =
    /\b(?:those|these|them|same|previous|above|earlier|its|their)\b|\b(?:it|that|this)\s*[?!.]*$|^(?:what about|how about|and |continue\b|go on\b|try again\b|yes\b|no\b|more\b|why\b|(?:export|summarize|shorten|rewrite|send|save|change|make|do|use|open|move|delete) (?:it|that|this)\b)/i.test(
      text,
    );
  if (!stop && !reference) return { stop: false };
  const sought = words(text);
  const ranked = new Map<string, { t: Topic; score: number }>();
  for (const t of getTopics()) {
    if (stop && !t.active) continue;
    const request = words(t.request),
      result = words(t.answer);
    let score = 0;
    for (const word of sought) score += request.has(word) ? 3 : result.has(word) ? 2 : 0;
    const previous = ranked.get(t.session);
    if (!previous) ranked.set(t.session, { t, score });
    else previous.score = Math.max(previous.score, score);
  }
  const sorted = [...ranked.values()].sort((a, b) => b.score - a.score);
  const best = sorted[0];
  if (best && ((best.score >= 2 && best.score - (sorted[1]?.score ?? 0) >= 2) || (sorted.length === 1 && (!stop || sought.size === 0))))
    return { target: best.t, stop };
  if (!sorted.length) return stop ? { stop, notice: 'There is no matching task running.' } : { stop: false };
  const choices = sorted.slice(0, 3).map(({ t }) => t);
  const prompt = 'Which request should I ' + (stop ? 'stop' : 'continue') + '?';
  const labels = choices.map((t) => t.request.trim().split('\n').at(-1)!.slice(0, 52));
  return {
    stop,
    notice: prompt + ' ' + labels.map((label, i) => i + 1 + '. ' + label).join(' · '),
    clarify: { text, stop, prompt, labels, choices: choices.map((t) => t.turnId) },
  };
}
