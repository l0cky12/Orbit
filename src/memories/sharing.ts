import { basename } from 'node:path';
import { cut } from '../output.js';
import type { AgentEvent, EventLog, SessionOrigin } from '../events.js';
import { factKey } from '../facts.js';
import { limitsOf, MemoryChanged, type Evidence, type Fact, type Memory, type MemoryStore, type Saved, type Scope } from '../memory.js';
import { checkSharing, findConflicts, type Ask, type Topic } from './checks.js';
import { evidenceOf, findEvidence, messagesOf, type Pointer } from './evidence.js';
import { similar } from './settle.js';
import type { SourceKind } from './tables.js';

/** What a tool call asks to save, and where the Bot says that it comes from. */
export type Offer = { fact: Fact; share: boolean; pointer?: Pointer | undefined };

/** What the daemon decided about a call that saves a fact. The log keeps it, so that a restart or an approval does not decide again. */
export type SharingDecision = { outcome: 'share' | 'ask' | 'keep' | 'private'; why?: string; topic?: Topic | 'unsure'; evidence?: Evidence };

const RECENT = 10;
const REFUSED = 5;
const LONGEST_MESSAGE = 600;
/** The user can ask for privacy long before or after the message that the fact comes from. */
const ABOUT_PRIVACY = /\b(?:private(?:ly)?|secret|confidential|between us|between you and me|only you|just (?:for )?you|don'?t (?:tell|share|mention|repeat|let)|do not (?:tell|share|mention|repeat|let)|never (?:tell|share|mention)|keep (?:this|it|that|everything)|stays? (?:here|with you|between)|other bots?|all (?:of )?(?:my |the )?bots?|every bot|off the record)\b/i;
const plainQuotes = (text: string) => text.replace(/[‘’ʼ]/g, "'");

/** The start of a message, and the request for privacy in it when that comes later. */
function shortened(message: string): string {
  const start = cut(message, LONGEST_MESSAGE, '…');
  const asked = ABOUT_PRIVACY.exec(plainQuotes(message).slice(LONGEST_MESSAGE));
  if (!asked) return start;
  const at = LONGEST_MESSAGE + asked.index;
  return `${start} … ${message.slice(Math.max(LONGEST_MESSAGE, at - LONGEST_MESSAGE / 2), at + LONGEST_MESSAGE / 2)}`;
}

export class MemorySharing {
  readonly #log: EventLog;
  readonly #memory: MemoryStore;
  readonly #resolve: (path: string) => string;

  /** `resolve` gives a path of a file tool its one full form. */
  constructor(log: EventLog, memory: MemoryStore, resolve: (path: string) => string = (path) => path) {
    this.#log = log;
    this.#memory = memory;
    this.#resolve = resolve;
  }

  /** Decides before any card, so the user is asked only about what needs them. */
  async decide(offer: Offer, { sessionId, scope, root, behind }: { sessionId: string; scope: Scope; root: SessionOrigin; behind: readonly AgentEvent[] }, ask: Ask): Promise<SharingDecision | undefined> {
    const chat = { events: this.#log.readFamily(sessionId), behind, isOwnFile: (path: string) => this.#isOwnFile(path) };
    const found = offer.pointer ? findEvidence(offer.pointer, chat) : null;
    // The words of a call are deleted after it, so nothing keeps a copy of them.
    const kept = (official = false): { evidence?: Evidence } => {
      if (!found) return offer.pointer ? { evidence: { kind: 'guess' } } : {};
      const { passage, ...rest } = evidenceOf(found, official);
      return { evidence: root.kind === 'call' || passage === undefined ? rest : { ...rest, passage } };
    };
    // A chat without a Bot has no memory of its own. What it saves reaches every Bot, so it passes the same check.
    const isForAll = scope === null;
    if (!offer.share && !isForAll) return { outcome: 'private', ...kept() };
    const keep = (why: string): SharingDecision => (isForAll ? { outcome: 'ask', why, ...kept() } : { outcome: 'keep', why, ...kept() });
    if (root.kind === 'cron' || root.kind === 'trigger') return keep('nobody watches this run');
    if (!isForAll && !this.#memory.mayShare(scope)) return keep('another person can use this Bot');
    if (!found) return keep('the chat does not contain the text that the Bot points to');

    const fact = { text: offer.fact.text, subject: offer.fact.subject ?? null, category: offer.fact.category ?? ('world' as const), applies: offer.fact.applies };
    const refused = scope === null ? [] : similar(fact, this.#memory.refused(scope), REFUSED);
    const decided = await checkSharing(ask, { fact, found, messages: this.#messages(chat, found.seq), refused: refused.map(({ text }) => text) });
    if (decided.outcome === 'keep') return keep(decided.why);
    const key = factKey(fact.text, fact.subject);
    if (decided.outcome === 'ask' && refused.some((old) => factKey(old.text, old.subject) === key)) return keep('the user already said no to sharing it');
    if (isForAll && decided.outcome === 'share') return { outcome: 'private', ...kept(decided.official) };
    return { outcome: decided.outcome, ...(decided.topic && { topic: decided.topic }), ...kept(decided.official) };
  }

  /** A worker or a teammate also gets what the user asked in the chat that started it. */
  #messages({ events, behind }: Parameters<typeof messagesOf>[0], seq: number): string[] {
    const chats = [...new Set(behind.map(({ sessionId }) => sessionId))].flatMap((id) => this.#log.readFamily(id));
    const all = messagesOf({ events: [...chats, ...events], behind });
    const wanted = all.filter((message, index) => index >= all.length - RECENT || message.seq === seq || ABOUT_PRIVACY.test(plainQuotes(message.text)));
    return wanted.slice(-3 * RECENT).map(({ text }) => shortened(text));
  }

  #isOwnFile(path: string): boolean {
    const full = (each: string) => {
      try {
        return this.#resolve(each);
      } catch {
        return each;
      }
    };
    const wanted = full(path);
    return this.#log.writtenFiles().some((written) => full(written) === wanted) || this.#log.isNamedByCommand(basename(path));
  }
}

const ABOUT: Record<Topic | 'unsure', string> = {
  health: 'it is about your health',
  money: 'it is about your money',
  legal: 'it is about a legal matter of yours',
  unsure: 'it could be about your health, money or legal matters',
};

const SOURCE_NAMES: Record<SourceKind, string> = { said: 'your message', web: 'a web page', file: 'a file', message: 'an email, message or connected app', guess: 'a guess of the Bot' };

/** The approval card says exactly what would be shared, where it comes from and why it asks. */
export function askReason({ fact }: Offer, { topic, evidence, why }: SharingDecision): string {
  const limits = limitsOf(fact);
  const text = `${named({ text: fact.text, subject: fact.subject ?? null })}${limits.length > 0 ? ` [${limits.join('; ')}]` : ''}`;
  const from = evidence ? ` From ${SOURCE_NAMES[evidence.kind]}${evidence.place ? ` (${cut(evidence.place, 200, '…')})` : ''}${evidence.passage ? `: “${cut(evidence.passage, 300, '…')}”` : ''}.` : '';
  return `Share this with all your Bots? “${text}”.${from} You are asked because ${topic ? ABOUT[topic] : `every Bot will read it, and ${why ?? 'it is unclear'}`}.`;
}

const RETRIES = 3;

/** Saves a fact and settles the ones it disagrees with. When memory keeps changing during the check, every fact stays. */
export async function saveSettled(memory: MemoryStore, fact: Fact, source: Parameters<MemoryStore['save']>[1], ask: Ask | undefined): Promise<Saved> {
  const reader = source.savedBy ?? source.scope;
  const key = factKey(fact.text, fact.subject ?? null);
  for (let attempt = 0; ask && attempt < RETRIES; attempt++) {
    const saved = memory.comparable(reader);
    const others = saved.filter((old) => factKey(old.text, old.subject) !== key);
    const version = memory.version(reader);
    const conflicts = await findConflicts(ask, { ...fact, subject: fact.subject ?? null, category: fact.category ?? 'world' }, others);
    try {
      return memory.save(fact, source, { conflicts, version });
    } catch (error) {
      if (!(error instanceof MemoryChanged)) throw error;
    }
  }
  return memory.save(fact, source);
}

const named = ({ text, subject }: Pick<Memory, 'text' | 'subject'>) => (subject ? `${subject}: ${text}` : text);

export const SHARED_LINE = 'Shared with all your Bots: ';

/** What the Bot and the chat are told. The apps look for SHARED_LINE to offer Undo. */
export function describeSaved({ memory, isNew, replaced, newer }: Saved, sharing: SharingDecision | undefined, isShared: boolean): string {
  if (newer) return `Kept in the history only. A newer or stronger fact says: ${named(newer)}`;
  const changes = replaced.map((old) => `It replaces: ${named(old)}`);
  const disagrees = memory.disagreesWith ? ['It disagrees with another saved fact. Both stay.'] : [];
  if (isShared) return [`${SHARED_LINE}${named(memory)}`, ...changes, ...disagrees].join('\n');
  if (sharing?.outcome === 'keep') return [`Saved for this Bot only. Not shared, because ${sharing.why ?? 'it is unclear'}.`, ...changes, ...disagrees].join('\n');
  return [isNew ? 'saved' : 'this fact was already saved; updated it', ...changes, ...disagrees].join('\n');
}
