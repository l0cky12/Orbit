/** What the owner's own message asks for around a call. Only typed words are read here, never what a tool, a page or another Bot said. */
export type Command =
  /** Without a code, the call on the calendar. */
  | { kind: 'join'; codes: string[]; isLocal: boolean }
  /** The user is in the call already. */
  | { kind: 'record'; isLocal: boolean }
  /** `isLocal` when the same message also asks for privacy. */
  | { kind: 'stop'; isLocal: boolean } | { kind: 'catch-up'; isLocal: boolean } | { kind: 'mute'; on: boolean; isLocal: boolean } | { kind: 'write' }
  | { kind: 'local'; on: boolean; always: boolean };

const LINK = /^(?:https:\/\/)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#]\S*)?$/i;
export const linkOf = (code: string) => `https://meet.google.com/${code}`;
export const codeIn = (link: string): string | null => LINK.exec(link.trim())?.[1]?.toLowerCase() ?? null;

/* The words that several patterns share, so that no two of them can disagree about what counts. */
const HERE = String.raw`(?:on|to) (?:this|my) (?:computer|machine|laptop|pc|device)`;
const KEPT = String.raw`(?:${HERE}|here|between us|local|private|confidential|offline|off the (?:record|cloud|internet))`;
const MODEL = String.raw`(?:ai|(?:language )?models?|the cloud|cloud|(?:a |the |your |my )?provider|openai|chatgpt|codex|claude|anthropic|google|gemini)`;
const NOT = String.raw`(?:do not|don['’]?t|never)`;
const JOINS = String.raw`(?:join(?: in(?:to)?)?|(?:hop|jump|get) (?:in(?:to)?|on(?:to)?)|sit in(?: on)?|dial in(?:to)?|listen in(?: on)?|attend)`;
const RECORDS = String.raw`(?:record|take notes (?:in|on|of|for|during))`;
const CALL = String.raw`(?:(?:the|my|this|our|that|a)\s+)?(?:(?:current|google|video|zoom)\s+)?(?:meeting|call|google meet|meet)(?: (?:i['’]m|we['’]re|i am|we are) in)?`;
const IT = String.raw`(?:it|this|that|everything|(?:this|the) (?:one|call|meeting|recording))`;
const THESE = String.raw`(?:(?:all|every|each)\s+)?(?:of\s+)?(?:my\s+)?(?:calls?|meetings?|recordings?)`;
const POLITE = String.raw`(?:(?:hey|hi|hello|ok|okay|please|pls|now|and|so|also|then|go ahead and|can you|could you|would you|will you|i need you to|you)[\s,.!]+)*`;
const END = String.raw`(?:[\s,.!?]+(?:for me|from now on|now|right now|please|pls|thanks|thank you|only))*[\s,.!?]*`;
const alone = (source: string) => new RegExp(`^${POLITE}(?:${source})${END}$`, 'i');

const PRIVATE = new RegExp(String.raw`\b(?:(?!here)${KEPT}(?:ly)?|(?:keep|leave)\b.{0,30}\bhere|students?|pupils?|transcript only|only (?:a |the )?transcript|(?:no|without(?: any)?) (?:${MODEL}|report)|(?:not|${NOT}|nothing)\b.{0,30}\b(?:${MODEL}|send|share|upload))\b`, 'i');
/** Broad on purpose: too much privacy costs a report, and too little cannot be undone. */
export const wantsLocal = (text: string) => PRIVATE.test(text);

const NEGATIVE = /\b(?:not|never|\w+n['’]t|dont|wont|cant|cannot|without|avoid|skip|cancel|hold off|wait|instead of)\b/i;
const LATER = /\b(?:when|if|once|later|soon|this (?:morning|afternoon|evening|week)|in the (?:morning|afternoon|evening)|half past|quarter (?:to|past)|\d{1,2}(?::\d\d)?\s?(?:[ap]m|o['’]clock)|(?:on |by )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}|after|before|next|last|yesterday|sometime|tomorrow|tonight|in (?:half an?|an?|a few|a couple(?: of)?|some|one|two|three|five|ten|fifteen|\d+) (?:min(?:ute)?s?|hours?|days?)|at (?:noon|midnight|\d{1,2}(?::\d\d)?(?:\s?[ap]m)?)|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

/** Next to a link: the bare request, or one that names the call in a word or two, such as "join the standup". */
const WITH_LINK = alone(String.raw`(?:${JOINS}|${RECORDS}|take notes)(?:\s+(?:${CALL}|this|it|here|(?:the|my|our) [\w-]+(?: (?:call|meeting|sync|review|standup))?))?(?:\s+(?:here|at|via|with|using|on|in|or|and))*[\s:,-]*`);
const JOIN = alone(String.raw`join|${JOINS}\s+${CALL}`);
const RECORD = alone(String.raw`start recording|${RECORDS}\s+${CALL}`);
const STOP = alone(String.raw`(?:stop|end|finish)(?: (?:the|this))? record(?:ing)?|(?:stop|end) taking notes|leave(?: the| this)? (?:meeting|call)`);
const MUTE = alone(String.raw`(un)?mute(?: (?:me|yourself|(?:my |the )?(?:mic|microphone)))?`);
const CATCH_UP = alone(String.raw`what (?:did|have) i miss(?:ed)?(?: so far)?|catch me up(?: on (?:the|this) (?:meeting|call))?|(?:give me a )?(?:recap|summary)(?: of (?:the|this) (?:meeting|call))? so far`);
const WRITE = alone(String.raw`(?:write|try|make)(?: me)? (?:the|that) (?:meeting |call )?report(?: again)?|(?:write|make)(?: me)? a (?:meeting|call) report|(?:retry|redo) the report`);
const ALWAYS_LOCAL = alone(String.raw`(?:always (?:keep|make) ${THESE}|(?:keep|make) (?:all|every|each) ${THESE}) ${KEPT}`);
const NEVER_LOCAL = alone(String.raw`(?:stop keeping|${NOT} keep) ${THESE} ${KEPT}(?: any ?more)?`);
const LOCAL = alone(String.raw`(?:keep|make) ${IT} (?:only )?${KEPT}|(?:no|${NOT} use(?: any)?) ${MODEL}(?: (?:for|in|on) ${IT})?|${NOT} (?:send|share|give|upload) ${IT} (?:to|with) (?:an? |any |the )?${MODEL}|(?:turn|switch) (?:off (?:the )?${MODEL}|(?:the )?${MODEL} off)(?: (?:for|in|on) ${IT})?|(?:run|do|record|handle|process) (?:this|the) (?:call|meeting|recording) ${KEPT}(?:ly)?|(?:(?:give me|use|i (?:just )?(?:want|need)|just) )?(?:only (?:a |the )?transcript|(?:a |the )?transcript only)(?: (?:for|of) ${IT})?`);
const SHARED = alone(String.raw`(?:use|you (?:can|may) use) (?:ai|a model)(?: again)?(?: (?:for|in|on) ${IT})?(?: again)?`);
/** The wish to keep the call here inside another request. It is no part of what is asked, and can hold a "don't". */
const PRIVATELY = new RegExp(String.raw`[\s,.;]*\b(?:(?:and|but|then)\b[\s,]*)?(?:please )?(?:(?:keep|make) (?:${IT} )?(?:only )?${KEPT}(?: only)?|privately|locally|${KEPT}(?: only)?|(?:the )?transcript only|only (?:a |the )?transcript|(?:no|without(?: any)?) (?:${MODEL}|report)|${NOT} (?:send|share|upload) .{0,40}$)`, 'gi');

/** The user's own words, without what they quote, forward or paste as code, and the calls that they link. */
function own(message: string): { words: string; codes: string[] } {
  const codes = new Set<string>();
  const words = message.split(/^\s*(?:-{2,}\s*(?:original|forwarded) message|on .+ wrote:|from: )/im, 1)[0]!
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”]*”|"[^"]*"|^\s*>.*$/gm, ' " ')
    // A paste can lose the space before the link.
    .replace(/(?<=^|\s)(join|meeting|call)(?=https:\/\/meet\.google\.com\/)/gi, '$1 ')
    .replace(/(?<=^|[\s<(])(?:https:\/\/)?meet\.google\.com\/[^\s<>)]*/gi, (token) => {
      const code = codeIn(token.replace(/[.,!;:?]+$/, ''));
      if (code) codes.add(code);
      return code ? ' ' : token;
    })
    .replace(/[<>()]/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return { words, codes: [...codes] };
}

/** "Stop recording on this computer" says where, and is no wish to keep the call there. */
const PLACE = new RegExp(String.raw`\b(recording|notes|mic|microphone|mute) ${HERE}`, 'gi');
const withoutPlace = (words: string) => words.replace(PLACE, '$1');
const withoutPrivacy = (words: string) => words.replace(PRIVATELY, ' ').replace(/[ \t]+/g, ' ').trim();

export function commandIn(message: string, bot: string): Command | null {
  if (message.length > 2000 || /^Attached file: /m.test(message)) return null;
  const { words: said, codes } = own(message);
  const name = bot.trim().replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const words = said.replace(new RegExp(`^(?:hey |hi |ok |okay )?@?${name}(?![\\p{L}\\d])[\\s,:.!]*`, 'iu'), '');
  const isLocal = wantsLocal(said);
  const request = withoutPrivacy(words);

  if (codes.length) {
    if (!/[\p{L}\d]/u.test(request)) return { kind: 'join', codes, isLocal };
    return WITH_LINK.test(request) && !LATER.test(request) && !NEGATIVE.test(request) ? { kind: 'join', codes, isLocal } : null;
  }
  if (words.includes('"')) return null;
  if (ALWAYS_LOCAL.test(words)) return { kind: 'local', on: true, always: true };
  if (NEVER_LOCAL.test(words)) return { kind: 'local', on: false, always: true };
  if (LOCAL.test(words)) return { kind: 'local', on: true, always: false };
  if (SHARED.test(words)) return { kind: 'local', on: false, always: false };
  if (JOIN.test(request)) return { kind: 'join', codes: [], isLocal };
  if (RECORD.test(request)) return { kind: 'record', isLocal };
  if (STOP.test(request)) return { kind: 'stop', isLocal: wantsLocal(withoutPlace(said)) };
  const mute = MUTE.exec(request);
  if (mute) return { kind: 'mute', on: !mute[1], isLocal: wantsLocal(withoutPlace(said)) };
  if (CATCH_UP.test(request)) return { kind: 'catch-up', isLocal };
  return WRITE.test(words) ? { kind: 'write' } : null;
}

/** Work for the Bot, in which "keep it private" or "don't send it" is about that work. */
const WORK = new RegExp(String.raw`^${POLITE}(?:draft|write|reply|answer|e-?mail|send|post|publish|fix|debug|build|run|open|find|search|look|check|read|summari[sz]e|translate|explain|create|make an?|add|update|edit|change|delete|remove|book|schedule|remind|order|buy|message|tell|ask|give|show|list|plan|research|compare|set up|install|move|copy|rename|print|review|turn|put|save|upload|share|use|get|help|prepare)\b(?! (?:no|nothing|none)\b)`, 'i');
const ALLOWS = new RegExp(String.raw`\b(?:you (?:can|may)|feel free|(?:is|it['’]s) (?:ok|okay|fine) to|not (?:private|confidential|local))\b`, 'i');
/** What waits is a message or a file, and never a call. */
const NOT_YET = /\b(?:send|share|upload)\b.{0,20}\b(?:yet|until|before|unless)\b/i;
const OF_CALL = /\b(?:call|meeting|recording|transcript|(?:we|i|they) (?:say|said))\b/i;
const OF_IT = /\b(?:this|it|that|everything|report)\b/i;
const STOPS = /(?<!\b(?:not|never|\w+n['’]t|dont) )\b(?:stop|end|finish)(?: (?:the|this))? record(?:ing)?\b/i;

const clausesOf = (words: string) => words.split(/[.,;:!?\n]+\s*|\s+(?:and|but|so|then)\s+/i).filter(Boolean);

/**
 * During a call, a wish for privacy counts in any words, as long as the message is about the call and asks for no other
 * work. `isRecorder` says whether it went to the Bot that records. For another Bot, "it" is something else.
 */
export function privacyIn(message: string, isRecorder: boolean): Command | null {
  if (message.length > 200) return null;
  const { words } = own(message);
  if (!wantsLocal(words) || QUESTION.test(words) || ALLOWS.test(words)) return null;
  const isAboutCall = OF_CALL.test(words) || (isRecorder && OF_IT.test(words) && !NOT_YET.test(words));
  if (!isAboutCall || clausesOf(words).some((clause) => WORK.test(clause))) return null;
  return STOPS.test(words) ? { kind: 'stop', isLocal: true } : { kind: 'local', on: true, always: false };
}

/**
 * Whether one part of a message asks to keep the call here while the rest is for the Bot, as in "keep this call private
 * and remind me at five". The Bot still gets the message. `during` says who records now, or null after the call.
 */
export function asksPrivacyBeside(message: string, during: 'this Bot' | 'another Bot' | null): boolean {
  if (message.length > 2000 || /^Attached file: /m.test(message)) return false;
  const { words } = own(message);
  const clauses = clausesOf(words);
  const firstWork = clauses.findIndex((clause) => WORK.test(clause) && !LOCAL.test(clause));
  return clauses.some((clause, at) => {
    // After "draft a letter", "keep it private" is about the letter.
    if (LOCAL.test(clause) && (OF_CALL.test(clause) || (during === 'this Bot' && (firstWork < 0 || at < firstWork)))) return true;
    const isLoose = during !== null && words.length <= 200 && OF_CALL.test(clause) && wantsLocal(clause);
    return isLoose && ![WORK, QUESTION, ALLOWS].some((pattern) => pattern.test(clause));
  });
}

/** A request about a call of now, in looser words than `commandIn` takes. */
const LOOSE = new RegExp(String.raw`\b(?:${JOINS}|${RECORDS}|record)\s+(?:[\w'’]+\s+){0,3}(?:meeting|call|meet)\b|\b(?:meeting|call|meet)\b[^.!?\n]{0,60}[.!?,]?\s[^.!?\n]{0,30}\b(?:${JOINS})\b`, 'i');
const LOOSE_WITH_LINK = new RegExp(String.raw`\b(?:${JOINS}|record|take notes)\b`, 'i');
const QUESTION = /^(?:what|why|how|who|which|did|does|is|are|was)\b/i;
const NOW = /\b(?:now|(?:just|already) started|is starting|has started)\b/i;
/** What people ask about a text that they paste, which can hold an invitation of somebody else. */
const ABOUT_A_TEXT = /\b(?:summari[sz]e|translate|read|explain|rewrite|reply|answer|forward|remind|mail|e-?mail|message|says?|wrote|below|following|attached)\b/i;

/**
 * The calls that a Bot's model may start for this message: what the user linked while asking for it. Null when they did not
 * ask. A model that something talked into it calls this too, so only a short message of the user's own passes.
 */
export function mayStart(message: string): string[] | null {
  if (message.length > 400 || /^Attached file: /m.test(message)) return null;
  const { words, codes } = own(message);
  const request = withoutPrivacy(words);
  if (request.length > 160 || request.split('\n').filter((line) => line.trim()).length > 2) return null;
  if ([NEGATIVE, QUESTION, ABOUT_A_TEXT].some((pattern) => pattern.test(request)) || (LATER.test(request) && !NOW.test(request))) return null;
  return (codes.length ? LOOSE_WITH_LINK : LOOSE).test(request) ? codes : null;
}

const ACTIONS = {
  stop: { said: /\b(?:stop|end|finish|leave)\b/i, command: { kind: 'stop', isLocal: false } },
  mute: { said: /\bmute\b/i, command: { kind: 'mute', on: true, isLocal: false } },
  unmute: { said: /\bunmute\b|\b(?:mic|microphone|hear|listen)\b/i, command: { kind: 'mute', on: false, isLocal: false } },
  // It only takes away, so the Bot may be wrong about it.
  keep_local: { said: /(?:)/, command: { kind: 'local', on: true, always: false } },
} as const satisfies Record<string, { said: RegExp; command: Command }>;
export type Action = keyof typeof ACTIONS;
export const actions = Object.keys(ACTIONS) as [Action, ...Action[]];

/** What a Bot's model may change about the recording for this message. Null when the user's own words do not mention it. */
export const mayChange = (message: string, action: Action): Command | null => (ACTIONS[action].said.test(own(message).words) ? ACTIONS[action].command : null);
