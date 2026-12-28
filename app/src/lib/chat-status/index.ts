/** Keep the status short and never echo names, paths, or quoted messages. */
const phrases: readonly [RegExp, string][] = [
  [/^(?:start|create|open|launch|spin up|kick off)\b.{0,50}\b(?:t3|thread)\b/, 'Starting a thread…'],
  [/^export\b.*\bpdfs?\b/, 'Packing up PDFs…'],
  [/^(?:summarize|summarise|read|review)\b.*\bpdfs?\b/, 'Reading through PDFs…'],
  [/^(?:find|grab|get|list|locate|collect|pull|fetch|gather|search|look for|show)\b.*\bpdfs?\b/, 'Grabbing PDFs…'],
  [/^(?:outline\b|(?:draft|make|create|write)\b.*\boutline\b)/, 'Sketching an outline…'],
  [/^(?:organize|organise|tidy|sort|clean up)\b.*\bnotes?\b/, 'Tidying up notes…'],
  [/^(?:jot\b|note (?:this|that|down)\b|write (?:(?:this|that|it) )?down\b|(?:take|add|write|make|create|save|capture)\b.*\bnotes?\b)/, 'Jotting that down…'],
  [/^(?:edit|update|change|revise|append)\b.*\bnotes?\b/, 'Updating your notes…'],
  [/^(?:summarize|summarise|recap)\b/, 'Pulling out the highlights…'],
  [/^(?:rewrite|reword|polish|proofread)\b/, 'Polishing the wording…'],
  [/^(?:shorten|condense|trim)\b/, 'Trimming it down…'],
  [/^translate\b/, 'Finding the right words…'],
  [/^(?:draft|write|compose)\b.*\b(?:email|reply|message)\b/, 'Drafting a message…'],
  [/^(?:write|draft|compose)\b/, 'Putting pen to paper…'],
  [/^(?:run|rerun)\b.*\btests?\b/, 'Running the tests…'],
  [/^(?:review|check|look at)\b.*\b(?:pr|pull request|diff|changes)\b/, 'Reviewing the changes…'],
  [/^(?:debug|fix|troubleshoot)\b/, 'Tracking down the hiccup…'],
  [/\b(?:logs?|stack trace)\b/, 'Reading the logs…'],
  [/\b(?:repo|repository|codebase|source code)\b/, 'Digging into the code…'],
  [/\b(?:weather|forecast|temperature|rain|snow)\b/, 'Checking the forecast…'],
  [/\b(?:calendar|availability|free time)\b/, 'Checking your calendar…'],
  [/\b(?:inbox|emails?|unread mail)\b/, 'Looking through mail…'],
  [/\bnotes?\b/, 'Leafing through notes…'],
  [/\b(?:photos?|images?|pictures?|screenshots?)\b/, 'Looking through images…'],
  [/\b(?:folders?|directories)\b/, 'Looking through folders…'],
  [/\b(?:files?|documents?)\b/, 'Rounding up files…'],
  [/\b(?:t3|thread)\b/, 'Checking the thread…'],
  [/\b(?:spreadsheet|numbers|calculate|total|average)\b/, 'Crunching the numbers…'],
  [/\b(?:compare|comparison|versus|vs)\b/, 'Weighing the options…'],
  [/\b(?:verify|fact.check|double.check)\b/, 'Double-checking the details…'],
  [/\b(?:sources|references|citations)\b/, 'Gathering sources…'],
  [/\b(?:research|investigate|dig into)\b/, 'Doing a little digging…'],
  [/\b(?:search|look up|find|locate)\b/, 'Looking it up…'],
  [/\b(?:brainstorm|ideas|suggestions)\b/, 'Dreaming up ideas…'],
  [/\b(?:plan|itinerary|roadmap)\b/, 'Mapping it out…'],
  [/\b(?:checklist|to-do list|todo list)\b/, 'Making a list…'],
  [/\b(?:explain|walk me through|how does)\b/, 'Breaking it down…'],
  [/\b(?:why|figure out)\b/, 'Connecting the dots…'],
  [/\b(?:think|thoughts)\b/, 'Thinking it through…'],
];

export function phraseFor(text: string): string {
  const prompt = text.replace(/^> [^\n]+\n\n/, '').trimStart().slice(0, 240).toLowerCase()
    .replace(/\s+/g, ' ').replace(/^(?:(?:please|can you|could you|would you) )+/, '');
  return phrases.find(([pattern]) => pattern.test(prompt))?.[1] ?? 'Looking into this…';
}

export interface ChatActivity {
  turnId: string;
  queued: boolean;
  label: string;
}

/** Follow the newest runnable request. No timers or rotating task list. */
export function chatStatus(active: readonly ChatActivity[], approvals: ReadonlySet<string>) {
  for (let i = active.length - 1; i >= 0; i--) {
    const request = active[i]!;
    if (!request.queued && !approvals.has(request.turnId)) return { state: 'working', label: request.label } as const;
  }
  if (active.some(request => approvals.has(request.turnId))) return { state: 'idle', label: 'Waiting for your approval' } as const;
  return { state: 'working', label: 'Getting ready…' } as const;
}
