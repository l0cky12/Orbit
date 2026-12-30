import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { untilAborted } from '../abort.js';
import type { Provider } from '../provider.js';
import type { Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import type { MeetBrowser } from './browser.js';
import { asksForAction, asksToLeave, forChat, MeetingNotes, promisesAction, questionFor, spokenQuestions } from './notes.js';
import { isIntegrated, type GuestPrompt, type Join, type MeetTab, type Screen } from './tab.js';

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
/** Meet corrects a caption while the person speaks, so a spoken question counts after this pause. */
const PAUSE_MS = 2_000;
const ALONE_MS = 60_000;
/** Someone who sends the Bot ahead can be late. */
const EARLY_MS = 10 * 60_000;
const SILENT_MS = 60 * 60_000;
const SENT_AWAY = 'Someone in the call asked the Bot to leave.';
const NO_CHAT = 'The Bot found no chat that it could use in this meeting, so it answered no questions.';
const TEXT_LIMIT = 'The Bot reached its text limit and left. These notes are incomplete.';

type Status = 'opening' | 'guest_window' | 'refused' | 'requesting' | 'waiting' | 'captions' | 'listening' | 'taking_notes' | 'reconnecting' | 'leaving' | 'finishing';
type Live = Extract<Screen, { state: 'live' }>;
type GuestRefusal = Extract<Screen, { state: 'no_guest_entry' }>;
export type News = { id: string; session: string; request(question: string): void };
type Options = {
  bot: string;
  join: Join;
  browser: MeetBrowser;
  secrets: Pick<Secrets, 'redact'>;
  model: (() => Provider) | null;
  logger: Logger;
  checkpoint: (notes: string, captions: string) => void;
  news?: News;
};
export type Result = { notes: string; notice: string; summary: boolean };

const STOP_REASON = {
  window_closed: 'The guest window closed or left this meeting.',
  wrong_guest: 'I couldn’t verify my guest name. I stopped without reading the call.',
  denied: 'Meet declined my request to join. I won’t try again.',
  no_response: 'Meet closed the request without a response. I didn’t join.',
  guests_blocked: 'This meeting doesn’t allow guest access. I stayed out.',
  no_guest_entry: 'Meet stopped me before I could ask to join. There’s no request to admit. Check the link and whether this meeting allows guest bots.',
  blocked: 'Meet refused entry without giving a reason. Check the link and ask the host whether guests are allowed.',
  unsupported: 'Google Meet does not support this browser. I stopped without joining.',
  invalid: 'Meet could not find this meeting. Check the link or ask the host for a new one.',
  login: 'Meet asked for sign-in. I couldn’t join as a guest.',
  redirect: 'Meet opened a different page. Check the meeting link.',
  reloaded: 'The Meet page reloaded. Join again if the meeting is still running.',
  removed: 'The Bot was removed from the meeting.',
  ended: '',
};

export class Meeting {
  readonly id: string;
  readonly session: string | undefined;
  readonly startedAt = new Date().toISOString();
  readonly #options: Options;
  readonly #notes: MeetingNotes;
  readonly #capture = new AbortController();
  readonly #summary = new AbortController();
  #readingSince = 0;
  #status: Status = 'opening';
  #guestPrompt: GuestPrompt | undefined;
  #cancelled = false;
  #readFailures = 0;
  #chat = false;
  #warning = '';
  #speechStatus: Live['localSpeech'];
  #usedSpeech = false;
  #answer: string | null = null;
  #replyPending = false;
  #replies = new AbortController();
  #requests = 0;
  #gap = false;
  #replyAfter = 0;
  #questions: string[] = [];
  #liveSince = 0;
  #admitted = false;
  #hadChat = false;
  #isChatLogged = false;
  #asked = 0;
  #answered = 0;
  #lastSave = 0;
  #isIntroduced = false;
  #introFailed = false;
  #sendFailed = false;
  /** Captions that may still change, with the time of their last change. */
  readonly #speech = new Map<number, { text: string; at: number; muted: number }>();
  readonly #heard = new Map<number, number>();
  isForgotten = false;
  #isMuted = false;
  #hadCompany = false;
  #aloneSince = 0;
  #lastHeard = 0;
  #isSentAway = false;

  constructor(options: Options) {
    this.#options = options;
    this.id = options.news?.id ?? randomUUID();
    this.session = options.news?.session;
    this.#notes = new MeetingNotes(options.secrets);
  }

  privateTab: MeetTab['privateTab'];

  view() {
    const { join, model } = this.#options;
    const manualCaptions = this.#options.browser.guestWindow && !join.signedIn && this.#status === 'captions';
    return {
      id: this.id, startedAt: this.startedAt, name: join.name, signedIn: join.signedIn, code: join.code, status: this.#status,
      ...((this.#status === 'guest_window' || (this.#status === 'opening' && (join.entry === 'automatic' || join.entry === 'automaticChrome' || join.entry === 'integrated'))) &&
        this.#guestPrompt && { guestPrompt: this.#guestPrompt }),
      ...(isIntegrated(join.entry) && { integrated: true }),
      ...(this.privateTab && { tabVisible: this.privateTab.visible }),
      ...(join.avatarFrame && { avatarVideo: true }),
      ...(this.#status === 'guest_window' && (join.entry === 'assisted' || join.entry === 'integratedAssisted' || join.entry === 'assistedBackground') && { assisted: true }),
      chat: join.replies ? (this.#chat ? 'ready' : 'unavailable') : 'off', useModel: !!model, muted: this.#isMuted,
      count: this.#notes.count, recent: this.#notes.recent(),
      warning: this.#readFailures ? 'Waiting for Google Meet to respond.'
        : this.#status === 'guest_window' && this.#guestPrompt === 'sign_in'
          ? 'Stay signed out. If no guest form appears, choose Cancel join.'
        : this.#status === 'waiting' && this.#liveSince ? 'Back in the waiting room. Captions and replies are paused.'
        : manualCaptions && this.#speechStatus === 'failed' ? 'Local speech stopped. Turn on CC in the guest tab to keep taking notes.'
        : this.#speechStatus === 'active' && !this.#warning && (this.#status === 'listening' || this.#status === 'taking_notes')
          ? 'Using local speech recognition. Check the transcript for errors. Speakers are not identified.'
        : manualCaptions && isIntegrated(join.entry) ? 'If captions stay off, choose Pop out tab and turn on CC in Meet.'
        : manualCaptions && this.privateTab ? 'If captions stay off, choose Show Meet and turn on CC.'
        : manualCaptions ? 'If captions stay off, turn on CC in the guest window.' : this.#warning,
    };
  }

  soFar() {
    if (this.#status === 'refused') return this.#warning;
    const notes = this.#notes.excerpts();
    return notes ? 'So far, from the captions I’ve received. The call is still running.\n\n' + notes.slice(0, 16_000)
      : 'I haven’t received any captions yet. The meeting is still open.';
  }

  leave() {
    if (this.#status === 'refused') {
      this.#capture.abort();
      return;
    }
    if (this.#status === 'finishing' || this.#status === 'leaving') return;
    this.#cancelled = !this.#liveSince;
    if (this.#cancelled) this.#admission(this.#status, 'cancelled');
    this.#status = 'leaving';
    this.#capture.abort();
  }

  /** The Bot goes on taking notes. */
  mute(on: boolean): boolean {
    if (!this.#options.join.replies) return false;
    this.#isMuted = on;
    if (on) {
      this.#clearReplies();
      for (const line of this.#speech.values()) line.muted = spokenQuestions(this.#options.join.name, line.text).length;
    }
    return true;
  }

  #clearReplies() {
    this.#replies.abort();
    this.#replies = new AbortController();
    this.#replyPending = false;
    this.#questions = [];
    this.#answer = null;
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

  /** Only record known states and numeric status. Browser errors can contain private URLs and paths. */
  #admission(stage: Status | 'admitted', reason?: string, refusal?: GuestRefusal) {
    const { browser, join, logger } = this.#options;
    const entry = join.signedIn ? 'profile' : !browser.guestWindow ? 'background' : join.entry ?? 'manual';
    const { lookupStatus, lookupAtMedia } = refusal ?? {};
    logger.info(reason ? 'Google Meet admission stopped' : 'Google Meet admission', {
      guest: !join.signedIn, entry, stage, ...(this.#guestPrompt && { prompt: this.#guestPrompt }),
      ...(reason && { reason }), ...(lookupStatus && Number.isInteger(lookupStatus) && { lookupStatus }),
      ...(lookupAtMedia && ['complete', 'pending', 'not_started'].includes(lookupAtMedia) && { lookupAtMedia }),
      elapsedMs: Date.now() - (this.#readingSince || Date.parse(this.startedAt)),
    });
  }

  async run(): Promise<Result> {
    const { bot, browser, join, model, checkpoint } = this.#options;
    let tab: MeetTab | undefined;
    let notice = '';
    try {
      const opening = AbortSignal.any([this.#capture.signal, AbortSignal.timeout(OPEN_MS)]);
      tab = await browser.open(bot, join, opening);
      if (isIntegrated(join.entry) || join.entry === 'assistedBackground') this.privateTab = tab.privateTab;
      notice = await this.#follow(tab);
    } catch {
      if (!this.#capture.signal.aborted) {
        if (!this.#liveSince) this.#admission(this.#status, tab ? 'reader_unavailable' : 'browser_unavailable');
        else this.#options.logger.info('Google Meet reader stopped', { stage: this.#status, failures: this.#readFailures });
        notice = tab
          ? 'Skydocked lost contact with Meet. Check the connection and the meeting window.'
          : isIntegrated(join.entry) ? 'Could not start the private Meet tab. Check Electron and, for avatar video, Bubblewrap. No other browser was opened.'
          : join.avatarFrame ? 'Could not open the isolated avatar window. Check Bubblewrap and Chrome, or turn off avatar video.'
          : browser.guestWindow && !join.signedIn
            ? 'Could not start the guest window. Check the desktop and the configured guest browser.'
            : 'Could not open Google Meet. Check that Chrome can start and that you are online.';
      }
    } finally {
      this.privateTab = undefined;
      this.#capture.abort();
      this.#status = 'leaving';
      const final = await tab?.close().catch(() => {
        this.#options.logger.error('could not confirm Google Meet browser cleanup');
        notice = [notice, 'I couldn’t confirm that the Meet browser closed. Check the window and close it if it’s still open.'].filter(Boolean).join(' ');
        this.#gap ||= this.#admitted;
      });
      if (final && this.#admitted) {
        this.#notes.add(final.captions);
        if (final.overflow || this.#notes.full) notice = TEXT_LIMIT;
      }
    }
    if (this.#liveSince && join.replies) {
      this.#options.logger.info('the Google Meet chat ended', { worked: this.#hadChat, asked: this.#asked, answered: this.#answered });
    }
    const withChat = (text: string) => [text,
      this.#usedSpeech && 'Local speech recognition was active. Check unlabeled lines for errors.',
      this.#gap && 'Some captions may be missing.', this.#isChatLogged && !this.#hadChat && NO_CHAT].filter(Boolean).join(' ');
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
        const summary = await untilAborted(signal, this.#notes.ask(model(), { name: join.name, question: null }, signal));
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
    const attended = this.#options.browser.guestWindow && !this.#options.join.signedIn;
    const start = Date.now();
    this.#readingSince = start;
    let waiting = 0;
    let requested = 0;
    let withoutCaptions = 0;
    let missing = 0;
    let unsaved = false;
    let leaving: string | null;
    const save = (now: number) => {
      this.#options.checkpoint(this.#notes.excerpts(), this.#notes.transcript());
      this.#lastSave = now;
      unsaved = false;
    };
    const refused = async (reason: string, message: string, refusal?: GuestRefusal) => {
      this.#admission(this.#status, reason, refusal);
      // Only hold a visible, terminal refusal before admission. No more
      // reads, clicks or model calls while the owner inspects the page.
      if (attended && !this.#liveSince && tab.holdRefusal &&
          ['no_guest_entry', 'blocked', 'denied', 'guests_blocked', 'invalid', 'unsupported', 'no_response'].includes(reason)) {
        this.#status = 'refused';
        this.#warning = message;
        await untilAborted(signal, tab.holdRefusal()).catch(() => {
          if (!signal.aborted) this.#options.logger.error('could not keep the refused guest window open');
        });
      }
      return message;
    };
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
      if ((screen.state === 'guest_window' || screen.state === 'opening') && screen.prompt && this.#guestPrompt !== screen.prompt) {
        this.#guestPrompt = screen.prompt;
        this.#admission(screen.state);
      }
      switch (screen.state) {
        case 'guest_window':
          this.#status = 'guest_window';
          if (now - start >= WAIT_MS) return refused('timeout', 'I closed the guest window after five minutes without a join request.');
          break;
        case 'opening':
        case 'requesting':
        case 'waiting':
          if (screen.state === 'requesting') requested ||= now;
          if (screen.state === 'waiting') {
            waiting ||= now;
            if (this.#admitted) {
              this.#admitted = false;
              this.#gap = true;
              this.#chat = false;
              this.#aloneSince = withoutCaptions = missing = 0;
              this.#clearReplies();
              this.#speech.clear();
              // Preserve final corrections without replaying speech or questions
              // on re-admission. An initial wait can never contribute captions.
              if (screen.beforeWaiting) {
                this.#notes.add(screen.beforeWaiting.captions);
                if (screen.beforeWaiting.overflow || this.#notes.full) return TEXT_LIMIT;
                unsaved ||= screen.beforeWaiting.captions.length > 0;
              }
              if (unsaved) save(now);
            }
          }
          if (waiting) {
            if (this.#status !== 'waiting') this.#admission('waiting');
            this.#status = 'waiting';
            if (now - waiting >= WAIT_MS) return refused('timeout', 'I left after five minutes waiting for admission.');
          } else if (requested) {
            if (this.#status !== 'requesting') this.#admission('requesting');
            this.#status = 'requesting';
            if (now - requested >= OPEN_MS) return refused('unconfirmed', 'Meet didn’t confirm my request to join. Check the link with the host.');
          } else if (now - start >= OPEN_MS) {
            if (this.#guestPrompt === 'sign_in') return refused('timeout', 'Meet showed sign-in but no guest form appeared within a minute. I stayed signed out and didn’t ask to join.');
            if (this.#guestPrompt === 'name') return refused('timeout', 'I couldn’t submit my guest name within a minute. There’s no confirmed request to admit.');
            return refused('timeout', 'Meet could not start the join request. Check the meeting link.');
          }
          break;
        case 'gone':
          this.#gap = true;
          this.#status = 'reconnecting';
          this.#chat = false;
          missing ||= now;
          if (now - missing >= RECONNECT_MS) return 'Meet stopped showing the call controls. Join again if the meeting is still running.';
          break;
        case 'live':
          if (!this.#admitted) this.#admission('admitted');
          this.#admitted = true;
          this.#liveSince ||= now;
          this.#speechStatus = screen.localSpeech;
          this.#usedSpeech ||= screen.localSpeech === 'active';
          this.#gap ||= screen.localSpeech === 'failed';
          waiting = requested = 0;
          missing = 0;
          withoutCaptions = screen.enabled ? 0 : withoutCaptions || now;
          this.#gap ||= !screen.enabled && this.#notes.count > 0;
          this.#notes.add(screen.captions);
          this.#status = !screen.enabled ? 'captions' : this.#notes.count ? 'taking_notes' : 'listening';
          if (this.#notes.full || screen.overflow) return TEXT_LIMIT;
          if (withoutCaptions && now - withoutCaptions >= (attended ? 120_000 : CAPTIONS_MS)) return 'The Bot left because it could not turn on captions in Meet.';
          unsaved ||= screen.captions.length > 0;
          if (unsaved && now - this.#lastSave >= CHECKPOINT_MS) save(now);
          await this.#respond(tab, screen, now);
          leaving = this.#isSentAway ? SENT_AWAY : this.#idleReason(screen, now);
          if (leaving) return leaving;
          break;
        default:
          if (this.#liveSince) return STOP_REASON[screen.state];
          if (screen.state === 'login' && this.#options.join.signedIn) {
            return refused('login', 'Meet didn’t recognize the saved profile. I couldn’t join.');
          }
          if (screen.state === 'no_guest_entry') {
            const message = screen.lookupStatus === 403
              ? 'Meet stopped me before I could ask to join. Google denied the meeting lookup (HTTP 403). There’s no request to admit. This can happen even when the host allows requests. The status code doesn’t tell us why.'
              : STOP_REASON.no_guest_entry;
            return refused(screen.state, message, screen);
          }
          return refused(screen.state, STOP_REASON[screen.state]);
      }
      await delay(750, undefined, { signal });
    }
    return '';
  }

  /** Why nobody needs the Bot here any more. An unknown number of people is no reason. */
  #idleReason({ people, captions }: Live, now: number): string | null {
    if (captions.length > 0 || !this.#lastHeard) this.#lastHeard = now;
    if (people !== 1 || captions.length > 0) {
      this.#aloneSince = 0;
      this.#hadCompany ||= captions.length > 0 || (people ?? 0) > 1;
    } else this.#aloneSince ||= now;
    if (this.#aloneSince && now - this.#aloneSince >= (this.#hadCompany ? ALONE_MS : EARLY_MS)) {
      return this.#hadCompany ? 'Everyone else left, so the Bot left too.' : 'Nobody else joined within ten minutes, so the Bot left.';
    }
    return now - this.#lastHeard >= SILENT_MS ? 'Nobody spoke for an hour, so the Bot left.' : null;
  }

  /** The questions that people asked the Bot out loud and have finished. */
  #spoken(screen: Live, now: number): string[] {
    for (const { id, text } of screen.captions) {
      // One Meet row can span mute and resume. Suppress only the mentions heard while muted.
      const muted = this.#isMuted ? spokenQuestions(this.#options.join.name, text).length : this.#speech.get(id)?.muted ?? 0;
      this.#speech.set(id, { text, at: now, muted });
    }
    return [...this.#speech].flatMap(([id, { text, at, muted }]) => {
      if (now - at < PAUSE_MS) return [];
      this.#speech.delete(id);
      const questions = spokenQuestions(this.#options.join.name, text);
      const before = this.#heard.get(id) ?? 0;
      if (questions.length > before) this.#heard.set(id, questions.length);
      return questions.slice(before).filter((question, index) => before + index >= muted || asksToLeave(question));
    });
  }

  #say(tab: MeetTab, text: string): Promise<boolean> {
    if (this.#isMuted || this.#capture.signal.aborted) return Promise.resolve(false);
    return tab.reply(text, AbortSignal.any([this.#capture.signal, this.#replies.signal, AbortSignal.timeout(5000)])).catch(() => false);
  }

  async #respond(tab: MeetTab, screen: Live, now: number) {
    const { join, model, secrets } = this.#options;
    const signal = AbortSignal.any([this.#capture.signal, this.#replies.signal]);
    this.#chat = screen.chat && this.#isIntroduced && !this.#sendFailed;
    const spoken = this.#spoken(screen, now);
    const typed = (join.replies ? screen.messages : []).map((message) => questionFor(join.name, message)).filter((question) => question !== null);
    const asked = [...typed, ...spoken];
    if (asked.some(asksToLeave)) {
      this.#isSentAway = true;
      if (screen.chat && join.replies && !this.#isMuted) await this.#say(tab, `${join.name} (AI) is leaving. It keeps the notes that it has so far.`);
      return;
    }
    if (!join.replies) return;
    if (!this.#isChatLogged && (screen.chat || now - this.#liveSince >= CHAT_MS)) {
      this.#isChatLogged = true;
      this.#options.logger.info('the Google Meet chat', { works: screen.chat, found: await tab.outline() });
    }
    if (!screen.chat || signal.aborted || this.#isMuted || this.#introFailed) return;
    if (!this.#isIntroduced) {
      this.#isIntroduced = await this.#say(tab, `${join.name} (AI) is here to take notes. To ask something, say or type “${join.name}, …”. To send it away: “${join.name}, leave the call”.`);
    }
    if (!this.#isIntroduced) {
      // Once submitted, an interrupted confirmation is ambiguous. Never repeat the introduction.
      this.#introFailed = true;
      this.#warning = 'Meet could not confirm a message. Replies are off for this call.';
      return;
    }
    this.#chat = !this.#sendFailed;
    this.#hadChat = true;
    if (signal.aborted) return;
    if (this.#answer) {
      const text = forChat(secrets.redact(this.#answer), join.signedIn ? `${join.name} (AI): ` : '');
      this.#answer = null;
      const sent = text && await this.#say(tab, text);
      if (signal.aborted) return;
      this.#sendFailed = !sent;
      this.#chat = !!sent;
      if (sent) this.#answered++;
      this.#warning = sent ? '' : 'Meet could not accept a reply. Check whether the host allows chat.';
      this.#replyAfter = now + 5000;
    }
    for (const question of asked) {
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
    if (asksForAction(question)) {
      if (this.#requests++ < 5) this.#options.news?.request(secrets.redact(question));
      this.#answer = 'I can only take notes and answer questions about this call. I haven’t taken any action.';
      return;
    }
    if (!model || !this.#notes.count) {
      this.#answer = this.#notes.answer(question, join.name);
      return;
    }
    this.#replyPending = true;
    // Keep reading corrections and leave requests while the model is answering.
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(REPLY_MS)]);
    void untilAborted(timeout, Promise.resolve().then(() => this.#notes.ask(model(), { name: join.name, question }, timeout)))
      .then((text) => {
        if (signal.aborted) return;
        this.#answer = promisesAction(text)
          ? 'I can only answer questions about this call. I haven’t taken any action.' : text;
      })
      .catch(() => {
        if (!signal.aborted && !this.#isMuted) {
          this.#warning = 'The model did not answer. The Bot will quote matching captions.';
          this.#answer = this.#notes.answer(question, join.name);
        }
      })
      .finally(() => { if (!signal.aborted) this.#replyPending = false; });
  }
}
