import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { untilAborted } from '../abort.js';
import type { Provider } from '../provider.js';
import type { Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import type { MeetBrowser } from './browser.js';
import { forChat, MeetingNotes, questionFor } from './notes.js';
import type { Join, MeetTab, Screen } from './tab.js';

const OPEN_MS = 60_000;
const WAIT_MS = 5 * 60_000;
const CAPTIONS_MS = 30_000;
const CALL_MS = 8 * 60 * 60_000;
const CHECKPOINT_MS = 10_000;
const READ_MS = 10_000;
const RECONNECT_MS = 20_000;
const REPLY_MS = 25_000;
const SUMMARY_MS = 3 * 60_000;
const CHAT_MS = 15_000;
const NO_CHAT = 'The Bot found no chat that it could use in this meeting, so it answered no questions.';
const TEXT_LIMIT = 'The Bot reached its text limit and left. These notes are incomplete.';

type Status = 'opening' | 'waiting' | 'captions' | 'listening' | 'taking_notes' | 'reconnecting' | 'leaving' | 'finishing';
type Live = Extract<Screen, { state: 'live' }>;
type Options = {
  bot: string;
  join: Join;
  browser: MeetBrowser;
  secrets: Pick<Secrets, 'redact'>;
  model: (() => Provider) | null;
  logger: Logger;
  checkpoint: (notes: string, captions: string) => void;
};
export type Result = { notes: string; notice: string; summary: boolean };

const STOP_REASON = {
  denied: 'Meet refused entry. Ask the host to allow this Bot or invite its Google account.',
  blocked: 'Meet turned the Bot away. Check the link, then join with a Google account the host has invited.',
  unsupported: 'Google Meet does not support this browser. Update Chrome and try again.',
  invalid: 'Meet could not find this meeting. Check the link or ask the host for a new one.',
  login: 'The Bot is not signed in to Google. Sign it in, then join again.',
  redirect: 'Meet opened a different page. Check the link and the Bot’s Google account.',
  reloaded: 'The Meet page reloaded. Join again if the meeting is still running.',
  removed: 'The Bot was removed from the meeting.',
  ended: '',
};

export class Meeting {
  readonly id = randomUUID();
  readonly startedAt = new Date().toISOString();
  readonly #options: Options;
  readonly #notes: MeetingNotes;
  readonly #capture = new AbortController();
  readonly #summary = new AbortController();
  #status: Status = 'opening';
  #cancelled = false;
  #readFailures = 0;
  #chat = false;
  #warning = '';
  #answer: string | null = null;
  #replyPending = false;
  #replyAfter = 0;
  #questions: string[] = [];
  #liveSince = 0;
  #hadChat = false;
  #isChatLogged = false;
  #asked = 0;
  #answered = 0;
  #lastSave = 0;

  constructor(options: Options) {
    this.#options = options;
    this.#notes = new MeetingNotes(options.secrets);
  }

  view() {
    const { join, model } = this.#options;
    return {
      id: this.id, startedAt: this.startedAt, name: join.name, code: join.code, status: this.#status,
      chat: join.replies ? (this.#chat ? 'ready' : 'unavailable') : 'off', useModel: !!model,
      count: this.#notes.count, recent: this.#notes.recent(),
      warning: this.#readFailures ? 'Waiting for Google Meet to respond.' : this.#warning,
    };
  }

  leave() {
    if (this.#status === 'finishing' || this.#status === 'leaving') return;
    this.#cancelled = this.#status === 'opening' || this.#status === 'waiting';
    this.#status = 'leaving';
    this.#capture.abort();
  }

  skipSummary() {
    if (this.#status !== 'finishing') return false;
    this.#summary.abort();
    return true;
  }

  stop() {
    this.leave();
    this.#summary.abort();
  }

  async run(): Promise<Result> {
    const { bot, browser, join, model, checkpoint } = this.#options;
    let tab: MeetTab | undefined;
    let notice = '';
    try {
      const opening = AbortSignal.any([this.#capture.signal, AbortSignal.timeout(OPEN_MS)]);
      tab = await browser.open(bot, join, opening);
      notice = await this.#follow(tab);
    } catch {
      if (!this.#capture.signal.aborted) notice = tab
        ? 'Skydocked lost contact with Meet. Check the connection and rejoin if the call is still running.'
        : 'Could not open Google Meet. Check that Chrome can start and that you are online.';
    } finally {
      this.#capture.abort();
      this.#status = 'leaving';
      const final = await tab?.close();
      if (final) {
        this.#notes.add(final.captions);
        if (final.overflow || this.#notes.full) notice = TEXT_LIMIT;
      }
    }
    if (this.#liveSince && join.replies) {
      this.#options.logger.info('the Google Meet chat ended', { worked: this.#hadChat, asked: this.#asked, answered: this.#answered });
    }
    const withChat = (text: string) => [text, this.#isChatLogged && !this.#hadChat && NO_CHAT].filter(Boolean).join(' ');
    this.#status = 'finishing';
    const notes = this.#notes.excerpts();
    if (!notes) {
      const reason = this.#cancelled ? 'Join cancelled.' : 'No captions arrived before the Bot left.';
      return { notes, summary: false, notice: withChat(notice || reason) };
    }
    checkpoint(notes, this.#notes.transcript());
    if (this.#summary.signal.aborted) notice = 'Skydocked stopped during the meeting. Only partial notes are available.';
    else if (model) {
      const signal = AbortSignal.any([this.#summary.signal, AbortSignal.timeout(SUMMARY_MS)]);
      try {
        const summary = await untilAborted(signal, this.#notes.ask(model(), null, signal));
        return { notes: summary, summary: true, notice: withChat(notice) };
      } catch {
        if (!this.#summary.signal.aborted) {
          notice = [notice, 'The model could not finish a summary. Skydocked saved caption excerpts.'].filter(Boolean).join(' ');
        }
      }
    }
    return { notes, summary: false, notice: withChat(notice) };
  }

  async #follow(tab: MeetTab): Promise<string> {
    const signal = this.#capture.signal;
    const start = Date.now();
    let waiting = 0;
    let withoutCaptions = 0;
    let missing = 0;
    let unsaved = false;
    while (!signal.aborted) {
      const read = AbortSignal.any([signal, AbortSignal.timeout(READ_MS)]);
      let screen: Screen;
      try {
        screen = await tab.read(read);
        this.#readFailures = 0;
      } catch (error) {
        if (signal.aborted || ++this.#readFailures >= 3) throw error;
        await delay(750, undefined, { signal });
        continue;
      }
      signal.throwIfAborted();
      const now = Date.now();
      if (now - start >= CALL_MS) return 'The Bot left after eight hours. Notes cover that time only.';
      switch (screen.state) {
        case 'opening':
          this.#status = 'opening';
          if (now - start >= OPEN_MS) return 'Meet could not start the join request. Check the link and the Bot’s Google account.';
          break;
        case 'waiting':
          this.#status = 'waiting';
          waiting ||= now;
          if (now - waiting >= WAIT_MS) return 'The host did not admit the Bot within five minutes.';
          break;
        case 'gone':
          this.#status = 'reconnecting';
          this.#chat = false;
          missing ||= now;
          if (now - missing >= RECONNECT_MS) return 'Meet stopped showing the call controls. Join again if the meeting is still running.';
          break;
        case 'live':
          missing = 0;
          withoutCaptions = screen.enabled ? 0 : withoutCaptions || now;
          this.#status = !screen.enabled ? 'captions' : this.#notes.count || screen.captions.length ? 'taking_notes' : 'listening';
          this.#notes.add(screen.captions);
          if (this.#notes.full || screen.overflow) return TEXT_LIMIT;
          if (withoutCaptions && now - withoutCaptions >= CAPTIONS_MS) return 'The Bot left because it could not turn on captions in Meet.';
          unsaved ||= screen.captions.length > 0;
          if (unsaved && now - this.#lastSave >= CHECKPOINT_MS) {
            this.#options.checkpoint(this.#notes.excerpts(), this.#notes.transcript());
            this.#lastSave = now;
            unsaved = false;
          }
          await this.#respond(tab, screen, now);
          break;
        default:
          return STOP_REASON[screen.state];
      }
      await delay(750, undefined, { signal });
    }
    return '';
  }

  async #respond(tab: MeetTab, screen: Live, now: number) {
    const { join, model, secrets } = this.#options;
    const signal = this.#capture.signal;
    this.#chat = screen.chat;
    this.#liveSince ||= now;
    if (!join.replies) return;
    this.#hadChat ||= screen.chat;
    if (!this.#isChatLogged && (screen.chat || now - this.#liveSince >= CHAT_MS)) {
      this.#isChatLogged = true;
      this.#options.logger.info('the Google Meet chat', { works: screen.chat, found: await tab.outline() });
    }
    if (!screen.chat) return;
    if (this.#answer) {
      const text = forChat(secrets.redact(this.#answer), join.signedIn ? `${join.name} (AI): ` : '');
      this.#answer = null;
      const sent = text && await tab.reply(text, AbortSignal.any([signal, AbortSignal.timeout(5000)])).catch(() => false);
      if (sent) this.#answered++;
      this.#warning = sent ? '' : 'Meet could not accept a reply. Check whether the host allows chat.';
      this.#replyAfter = now + 5000;
    }
    for (const message of screen.messages) {
      const question = questionFor(join.name, message);
      if (!question) continue;
      this.#asked++;
      if (this.#questions.length >= 3) {
        this.#warning = 'The Bot received too many questions at once and skipped some. Ask again in a moment.';
        break;
      }
      this.#questions.push(question);
    }
    if (signal.aborted || this.#replyPending || now < this.#replyAfter) return;
    const question = this.#questions.shift();
    if (!question) return;
    if (!model || !this.#notes.count) {
      this.#answer = this.#notes.answer(question);
      return;
    }
    this.#replyPending = true;
    // Keep reading corrections and leave requests while the model is answering.
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(REPLY_MS)]);
    void untilAborted(timeout, Promise.resolve().then(() => this.#notes.ask(model(), question, timeout)))
      .then((text) => { this.#answer = text; })
      .catch(() => {
        if (!signal.aborted) {
          this.#warning = 'The model did not answer. The Bot will quote matching captions.';
          this.#answer = this.#notes.answer(question);
        }
      })
      .finally(() => { this.#replyPending = false; });
  }
}
