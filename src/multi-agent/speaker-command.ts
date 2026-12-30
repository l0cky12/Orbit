import { matchingBots, type Named } from './mentions.js';
import { Refused } from './schema.js';

/** `speaker` is the only Bot that replies from now on, or null for every Bot. `rest` is what else the message says. */
type SpeakerCommand = { speaker: string | null; rest: string };

const words = (list: string) => new Set(list.split(/\s+/));

const REPLY = words('respond responds responding reply replies replying replys answer answers answering talk talks talking speak speaks speaking awnser anser answr repond respnd rply hear');
const EVERYONE = words("everyone everybody everyone's everybody's evryone everyon evrybody everbody");
const NOBODY = words('nobody noone anyone anybody any no');
const EXCEPT = words('but except besides');
const STOP = words('stop quiet silent shut');
const OTHERS = words('else rest other others');
/** Words that a command can have besides those above. A sentence with any other word is about something else. */
const FILLER = words(`only alone just a again able allowed all am an and any anymore are as at back be bot bots can chat every for forward free from gets going here hey hi i i'd i'll id in is it
  let lets let's like may me message messages more must my normal now of ok okay on one ones onward onwards out please pls plz point reset room should so starting stay than thank thanks that the
  them then there these this time to undo up us want wants we were which who will you you're your youre 1`);
const NEGATION = words("don't dont not never");
/** These open a question also when the user leaves out the question mark. */
const ASKING = words('can may should must will is are');
/** After one of these, "answer" and "reply" are things and not something that a Bot does. */
const ARTICLES = words('the a an any no my your that this these');
/** "Only Pip can answer that" says what Pip knows. */
const OBJECTS = words('that this it them these the there');
/** What can stand between "everyone" and the verb. */
const MODAL = words('can may should must will all be is are free able allowed to now please pls plz again');
/** "Just Pip from now on" has no verb, so nothing else may be in it. */
const VERBLESS = words("ok okay hey only alone just from now on here out this point forward onward onwards going please pls plz thanks you're youre my the one bot");

const vocabulary = [REPLY, EVERYONE, NOBODY, EXCEPT, STOP, OTHERS, FILLER, NEGATION];
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const has = (tokens: readonly string[], set: ReadonlySet<string>) => tokens.some((token) => set.has(token));

/** Keep the matched word until we know this is a command. Ordinary conversation can mention a shared name. */
function tokensOf(sentence: string, bots: readonly Named[]): string[] {
  const named = bots.flatMap(({ id, name }) => [name.trim(), id]).filter(Boolean).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}_])@?(${named.map(escaped).join('|')})(?![\p{L}\p{N}_])|[\p{L}\p{N}'_]+`, 'giu');
  return [...sentence.matchAll(pattern)].map(([token, name]) => (name === undefined ? token.toLowerCase() : `@${name.toLowerCase()}`));
}

const isKnown = (token: string) => token.startsWith('@') || vocabulary.some((set) => set.has(token));

const isVerb = (tokens: readonly string[], at: number) =>
  REPLY.has(tokens[at] ?? '') && !ARTICLES.has(tokens[at - 1] ?? '') && !OBJECTS.has(tokens[at + 1] ?? '');

/** "Everyone can reply", "all of you reply", "any bot can reply" and "you can all reply", but not "all the answers". */
function everyoneReplies(tokens: readonly string[]): boolean {
  return tokens.some((token, at) => {
    const next = tokens[at + 1] ?? '';
    const before = tokens[at - 1] ?? '';
    let end = 0;
    if (EVERYONE.has(token)) end = at + 1;
    else if (token === 'all' && next === 'of') end = at + 3;
    else if (token === 'all' && next === 'the' && tokens[at + 2] === 'bots') end = at + 3;
    else if ((token === 'all' && next === 'bots') || ((token === 'any' || token === 'every') && next === 'bot')) end = at + 2;
    else if (token === 'all' && (/^(?:you|you're|youre|are)$/.test(before) || ASKING.has(before))) end = at + 1;
    if (end === 0) return false;
    while (MODAL.has(tokens[end] ?? '')) end++;
    return isVerb(tokens, end);
  });
}

/** Undefined when the sentence is no command. */
function speakerIn(sentence: string, bots: readonly Named[]): string | null | undefined {
  const tokens = tokensOf(sentence.replace(/,?\s*(?:got it|ok|okay|please|understood)\?+\s*$/i, ''), bots);
  const isQuestion = /\?\s*$/.test(sentence) && !/(?:got it|ok|okay|please|understood)\?+\s*$/i.test(sentence);
  const [first] = tokens;
  if (first === undefined || isQuestion || ASKING.has(first) || !tokens.every(isKnown)) return undefined;
  // "Reply only to this message" is about one message.
  const replies = tokens.some((_, at) => isVerb(tokens, at)) && !tokens.some((token, at) => token === 'to' && OBJECTS.has(tokens[at + 1] ?? ''));
  const names = [...new Set(tokens.filter((token) => token.startsWith('@')))];
  const exceptAt = tokens.findIndex((token) => EXCEPT.has(token));
  const onlyThis = tokens.some((token, at) => token === 'only' || token === 'alone' || (token === 'just' && tokens[at + 1]?.startsWith('@')));
  const restricts = onlyThis || exceptAt >= 0 || has(tokens, STOP) || has(tokens, OTHERS);
  if (!restricts && !has(tokens, NEGATION) && everyoneReplies(tokens)) return null;

  const [name] = names;
  if (name === undefined || names.length > 1) return undefined;
  // "Only answer Pip" is about whom to answer.
  if (tokens.some((token, at) => token === name && (tokens[at - 1] === 'to' || REPLY.has(tokens[at - 1] ?? '')))) return undefined;
  if (exceptAt >= 0) return replies && tokens.slice(0, exceptAt).some((token) => NOBODY.has(token)) && tokens.indexOf(name) > exceptAt ? name.slice(1) : undefined;
  if (!onlyThis || has(tokens, NEGATION) || (has(tokens, STOP) && !has(tokens, OTHERS))) return undefined;
  const isLasting = tokens.includes('from') && tokens.every((token) => token === name || VERBLESS.has(token));
  return replies || isLasting ? name.slice(1) : undefined;
}

/**
 * Reads a message like "only Pip respond to me" or "everyone respond". Every word of the sentence has to be one that such a
 * command uses, because a wrong guess silences the other Bots, and the menu of the room does the same without a guess.
 */
export function speakerCommand(text: string, bots: readonly Named[]): SpeakerCommand | null {
  const sentences = text.replaceAll('’', "'").match(/[^.!?;\n]+[.!?;\n]*/g) ?? [];
  for (const [at, sentence] of sentences.entries()) {
    const commas = [...sentence.matchAll(/,/g)].map(({ index }) => index);
    // The whole sentence first, and then less and less of its start.
    for (const end of [sentence.length, ...commas.reverse()]) {
      const word = speakerIn(sentence.slice(0, end), bots);
      if (word === undefined) continue;
      const choices = word === null ? [] : matchingBots(word, bots);
      if (choices.length > 1) throw new Refused('conflict', `More than one Bot is named ${word}. Choose a speaker from Who replies or use its @id.`);
      const speaker = choices[0]?.id ?? null;
      const rest = [...sentences.slice(0, at), sentence.slice(end).replace(/^,/, ''), ...sentences.slice(at + 1)]
        .filter((part) => !tokensOf(part, bots).every(isKnown))
        .join('')
        .trim();
      return { speaker, rest };
    }
  }
  return null;
}
