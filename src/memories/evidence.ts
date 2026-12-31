import { basename } from 'node:path';
import { ATTACHED_FILE } from '../session.js';
import { wordsOfUser, type AgentEvent } from '../events.js';
import type { ToolStatus } from '../events.js';
import type { Evidence } from '../memory.js';
import type { SourceKind } from './tables.js';

/** Where a Bot says that a fact comes from. */
export type Pointer = { kind: SourceKind; quote?: string | undefined };
/** The text itself, with what stands around it. A `message` stays with one Bot unless the user says otherwise. */
export type Found = { kind: Exclude<SourceKind, 'guess'>; seq: number; saidAt: string; passage: string; around: string; place?: string };

const SHORTEST_QUOTE = 12;
const AROUND = 300;
const LONGEST_PASSAGE = 500;

/** Pages that show the messages of other people. What they say is a message, not a web page. */
const MESSAGE_SITES = new RegExp(
  `(?:^|\\.)(?:${[
    'mail\\.google\\.com', 'gmail\\.com', 'mail\\.yahoo\\.com', 'mail\\.proton\\.me', 'mail\\.zoho\\.com', 'mail\\.aol\\.com', 'mail\\.ru', 'gmx\\.(?:com|net|de)', 'tuta\\.com', 'hey\\.com', 'fastmail\\.com', 'icloud\\.com',
    'outlook\\.(?:com|live\\.com|office\\.com|office365\\.com|cloud\\.microsoft)', 'teams\\.(?:microsoft\\.com|live\\.com|cloud\\.microsoft)', 'slack\\.com', 'discord\\.com', 'whatsapp\\.com', 'telegram\\.org', 'messenger\\.com',
    'messages\\.google\\.com', 'voice\\.google\\.com', 'chat\\.google\\.com', 'signal\\.org',
  ].join('|')})$`,
  'i',
);
/** The inbox of a site that also has public pages. */
const INBOXES = /(?:^|\.)(?:facebook\.com\/messages|linkedin\.com\/messaging|instagram\.com\/direct|(?:x|twitter)\.com\/(?:messages|i\/chat)|reddit\.com\/(?:message|chat)|tiktok\.com\/messages|airbnb\.[a-z.]+\/(?:guest\/)?messages)(?:[/?#]|$)/i;
const MESSAGE_FILES = /\.(?:eml|msg|mbox|emlx|ics|vcf)$/i;

/** Drops what a model changes when it copies text: case, spacing, Markdown marks and the shape of quotes. */
function folded(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  let offset = 0;
  for (const char of text) {
    const kept = /[*_`~>#]/.test(char) ? '' : /\s/.test(char) ? ' ' : char.normalize('NFKC').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑–—]/g, '-').toLowerCase();
    if (kept !== '' && !(kept === ' ' && (out === '' || out.endsWith(' ')))) {
      for (let index = 0; index < kept.length; index++) at.push(offset);
      out += kept;
    }
    offset += char.length;
  }
  return { text: out, at };
}

function find(text: string, quote: string): { passage: string; around: string } | null {
  const wanted = folded(quote).text.trim();
  const whole = folded(text);
  if (wanted === '' || (wanted.length < SHORTEST_QUOTE && wanted !== whole.text.trim())) return null;
  const start = whole.text.indexOf(wanted);
  if (start < 0) return null;
  const from = whole.at[start] ?? 0;
  const to = whole.at[start + wanted.length] ?? text.length;
  return { passage: text.slice(from, to).trim().slice(0, LONGEST_PASSAGE), around: text.slice(Math.max(0, from - AROUND), to + AROUND).trim() };
}

const fieldOf = (input: unknown, name: string): string => {
  const value: unknown = typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
  return typeof value === 'string' ? value : '';
};

type Read = { seq: number; at: string; tool: string; input: unknown; output: string; status: ToolStatus };

function readsIn(events: readonly AgentEvent[]): Read[] {
  const calls = new Map(events.flatMap((event) => (event.kind === 'tool_call' ? [[event.callId, event] as const] : [])));
  return events.flatMap((event) => {
    const call = event.kind === 'tool_result' ? calls.get(event.callId) : undefined;
    return event.kind === 'tool_result' && call ? [{ seq: event.seq, at: event.at, tool: call.tool, input: call.input, output: event.output, status: event.status }] : [];
  });
}

function isMessageSite(address: string): boolean {
  try {
    const { hostname, pathname } = new URL(address);
    return MESSAGE_SITES.test(hostname) || /^(?:web|e)?mail\./i.test(hostname) || INBOXES.test(hostname + pathname);
  } catch {
    return false;
  }
}

/** What kind of text a tool answered with. Null means that it can support no fact: a Bot or a program wrote it. */
function originOf({ tool, input, output }: Read, passage: string): Pick<Found, 'kind' | 'place'> | null {
  if (tool.startsWith('mcp__')) return { kind: 'message', place: tool.split('__')[1] ?? tool };
  if (tool === 'read_meeting_notes') return { kind: 'message', place: 'Meeting notes' };
  if (tool === 'web_search') {
    const result = output.split('\n\n').find((block) => block.includes(passage))?.split('\n').find((line) => /^https?:\/\//.test(line));
    return { kind: result && isMessageSite(result) ? 'message' : 'web', place: result ?? 'Web search' };
  }
  if (/^browser_(?:open|read|click|type|sign_in)$/.test(tool)) {
    const place = /^Address: (\S+)$/m.exec(output)?.[1] ?? fieldOf(input, 'url');
    return { kind: isMessageSite(place) ? 'message' : 'web', place };
  }
  if (tool === 'read_file') {
    const place = fieldOf(input, 'path');
    return { kind: MESSAGE_FILES.test(place) ? 'message' : 'file', place };
  }
  return null;
}

type Chat = {
  /** This conversation. */
  events: readonly AgentEvent[];
  /** The message of the user behind it, when it is in another conversation. */
  behind: readonly AgentEvent[];
  /** Whether a Bot or an app put this file there. Then it is not a source of its own. */
  isOwnFile(path: string): boolean;
};

export const messagesOf = ({ events, behind }: Pick<Chat, 'events' | 'behind'>) =>
  [...new Map([...behind, ...events].map((event) => [event.seq, event])).values()].flatMap((event) => wordsOfUser(event).map((text) => ({ seq: event.seq, at: event.at, text }))).sort((one, other) => one.seq - other.seq);

/** Finds the exact text that a Bot points to, newest first. Null means that it is not there or is of another kind. */
export function findEvidence(pointer: Pointer, chat: Chat): Found | null {
  const { quote } = pointer;
  if (pointer.kind === 'guess' || !quote) return null;
  if (pointer.kind === 'said') {
    for (const message of messagesOf(chat).reverse()) {
      const typed = message.text.split('\n').filter((line) => !ATTACHED_FILE.test(line)).join('\n');
      const found = find(typed, quote);
      if (found) return { kind: 'said', seq: message.seq, saidAt: message.at, ...found };
    }
    return null;
  }
  const reads = readsIn(chat.events).filter(({ status }) => status === 'ok').reverse();
  /** A file that an email or an app named is most likely its attachment. */
  const isAttachment = (path: string) => reads.some((read) => originOf(read, '')?.kind === 'message' && `${JSON.stringify(read.input)} ${read.output}`.includes(basename(path)));
  const places = reads.flatMap((read) => {
    const found = find(read.output, quote);
    const origin = found && originOf(read, found.passage);
    if (!found || !origin || (origin.kind === 'file' && chat.isOwnFile(origin.place ?? ''))) return [];
    const kind = origin.kind === 'file' && isAttachment(origin.place ?? '') ? ('message' as const) : origin.kind;
    return [{ ...origin, kind, ...found, seq: read.seq, saidAt: read.at }];
  });
  // The same words in an email and on a page count as the email, so naming the page does not get them out.
  return places.find(({ kind }) => kind === 'message') ?? places.find(({ kind }) => kind === pointer.kind) ?? null;
}

export const evidenceOf = ({ kind, seq, saidAt, passage, place }: Found, official = false): Evidence => ({
  kind, seq, saidAt, passage, ...(place && { place }), ...(official && { official }),
});
