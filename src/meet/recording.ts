import { z } from 'zod';
import type { Provider } from '../provider.js';
import { askModel } from './ask-model.js';
import { within } from './report.js';
import { noNotes, PART, partsOf, takeNotes, type RunningNotes } from './running-notes.js';
import { asksToStop } from './spoken-stop.js';
import { sharedOf, type Caption, type Transcript } from './transcript.js';

const CHECK_MS = 5_000;
/** The recorder reports every second or two. Count checks, not time, because the computer can sleep in between. */
const MISSED_CHECKS = 9;
/** For the last sentences of a slow speech model. */
const FINISHES_WITHIN_CHECKS = 12;
const SAVE_MS = 10_000;
const LONGEST_MS = 8 * 60 * 60_000;
const SILENT_MS = 60 * 60_000;
const RETRY_NOTES_MS = 60_000;

export type Heard = { captions: Caption[]; hearsMeeting: boolean; hearsYou: boolean; gap: boolean; ended: boolean };
export type RecordingState = 'recording' | 'stopping' | 'over';
type Options = {
  bot: string;
  app: string | null;
  transcript: Transcript;
  isLocal: boolean;
  isMuted: boolean;
  hearsYou: boolean;
  /** Names from the calendar, which help to write the names in the call. */
  guests: readonly string[];
  model(): Provider;
  /** The running notes could not be written. The report reads all words again. */
  failed(error: unknown): void;
  save(): void;
};

const CATCH_UP = [
  'Someone missed the last part of a call that still goes on. Tell them what they missed in two to seven short points, the latest and most important first: decisions, tasks with who does them, numbers and dates, and the question that is discussed right now.',
  'notes covers the call up to a moment, and lines are the words after it. Each line is [speaker, text]. "You" is the person who asks. Name a person only if the notes or the words name them.',
  'Write only what was said. If nothing worth telling happened, give one point that says so.',
].join('\n');
const CaughtUp = z.object({ points: z.array(z.string().trim().min(1).max(400)).min(1).max(8) });

/** One call that is recorded now. The desktop app records and writes down the words, and only those arrive here. */
export class Recording {
  readonly startedAt = Date.now();
  notes: RunningNotes = noNotes();
  hasGap = false;
  /** Words of this call may have reached a model. */
  hasAsked = false;
  isMuted = false;
  /** The recorder went silent, and nobody asked it to stop. */
  isLost = false;
  isLocal: boolean;
  state: RecordingState = 'recording';
  readonly #options: Options;
  readonly #mutes: [from: number, to: number][] = [];
  /** Words that began before this moment stay on the computer, whatever the user chooses later. */
  #sharedFrom = 0;
  #sharing = new AbortController();
  #taking: Promise<void> | null = null;
  #retryAt = 0;
  #missed = 0;
  #hears: { hearsMeeting: boolean; hearsYou: boolean };
  #hasHeard = false;
  #lastWords = Date.now();
  #lastSave = Date.now();
  #reason = '';
  #over!: (reason: string) => void;
  readonly over = new Promise<string>((resolve) => { this.#over = resolve; });

  constructor(options: Options) {
    this.#options = options;
    this.isLocal = options.isLocal;
    this.mute(options.isMuted);
    this.#hears = { hearsMeeting: true, hearsYou: options.hearsYou };
    const timer = setInterval(() => this.#check(), CHECK_MS);
    timer.unref();
    void this.over.then(() => clearInterval(timer));
  }

  get warning(): string {
    if (this.state !== 'recording') return '';
    if (this.#missed > 2) return 'Waiting for the recorder to answer.';
    if (!this.#hears.hearsMeeting) return this.#hasHeard ? 'No sound comes from the call. If it is over, the recording ends by itself.' : `${this.#options.app ?? 'Your browser'} plays no sound yet. Join the call there.`;
    return !this.#hears.hearsYou && !this.isMuted ? 'Your microphone is not available. Only the others are recorded.' : '';
  }

  #now = () => Date.now() - this.startedAt;

  /** What the recorder has to do next. */
  hear({ captions, gap, ended, ...hears }: Heard): { muted: boolean; stopping: boolean } {
    this.#missed = 0;
    this.#hears = hears;
    this.#hasHeard ||= hears.hearsMeeting;
    this.hasGap ||= gap;
    const { transcript, save } = this.#options;
    for (const caption of captions) {
      // A sentence that was still spoken when the user muted holds words from after it.
      const isMuted = caption.speaker === 'You' && this.#mutes.some(([from, to]) => caption.end > from && caption.start < to);
      if (!isMuted) transcript.add(caption, !this.isLocal && caption.start >= this.#sharedFrom);
    }
    const now = Date.now();
    if (captions.length) this.#lastWords = now;
    if (captions.length && now - this.#lastSave >= SAVE_MS) {
      this.#lastSave = now;
      save();
    }
    if (transcript.isFull) this.stop('The transcript reached its limit, so the recording stopped.');
    else if (ended) this.stop('');
    else if (captions.some(({ text }) => asksToStop(this.#options.bot, text))) this.stop('Someone in the call asked to stop the recording.');
    this.#keepNotes();
    return { muted: this.isMuted, stopping: this.state !== 'recording' };
  }

  mute(on: boolean): void {
    if (on === this.isMuted) return;
    this.isMuted = on;
    const last = this.#mutes.at(-1);
    if (on) this.#mutes.push([this.#now(), Infinity]);
    else if (last) last[1] = this.#now();
  }

  /**
   * From now on, nothing of the call goes to a model. What was said before stays here too, also if the user changes their
   * mind later, because only words that come after that are theirs to share.
   */
  keepLocal(on: boolean): void {
    if (on === this.isLocal) return;
    this.isLocal = on;
    if (on) {
      this.#sharing.abort();
      this.notes = noNotes();
      this.#options.transcript.withhold();
    } else {
      this.#sharing = new AbortController();
      this.#sharedFrom = this.#now();
    }
    this.#options.save();
  }

  /** Ends the listening. The recorder still sends the last sentences. */
  stop(reason: string): void {
    if (this.state !== 'recording') return;
    this.state = 'stopping';
    this.#missed = 0;
    this.#reason = reason;
  }

  /** The recorder has sent its last word, or it will never answer. */
  finish(): void {
    if (this.state === 'over') return;
    this.state = 'over';
    // Nothing waits for a model any more. The report reads all words again.
    this.#sharing.abort();
    this.#over(this.#reason);
  }

  /** Skydocked closes. The saved words are enough to go on later. */
  close(): void {
    this.finish();
  }

  #check(): void {
    this.#missed++;
    if (this.state === 'stopping') {
      if (this.#missed >= FINISHES_WITHIN_CHECKS) this.finish();
    } else if (this.#missed >= MISSED_CHECKS) {
      this.isLost = true;
      this.stop('Skydocked lost contact with the recorder. The transcript ends there.');
      this.finish();
    } else if (this.#now() >= LONGEST_MS) this.stop('The recording stopped after eight hours.');
    else if (Date.now() - this.#lastWords >= SILENT_MS) this.stop('Nobody spoke for an hour, so the recording stopped.');
  }

  #shared = () => sharedOf(this.#options.transcript.lines());

  /** The words after the notes, once they fill a part. The rest waits, because its last sentences can still change. */
  #keepNotes(): void {
    if (this.isLocal || this.#taking || this.state !== 'recording' || Date.now() < this.#retryAt) return;
    const [part, next] = partsOf(this.#shared().filter(({ start }) => start > this.notes.through), PART);
    if (!part || !next) return;
    const { signal } = this.#sharing;
    this.hasAsked = true;
    this.#taking = (async () => {
      try {
        const { bot, guests, model, save } = this.#options;
        const notes = await takeNotes(this.notes, part, { bot, people: guests, provider: model(), signal: within(signal) });
        if (signal.aborted) return;
        this.notes = notes;
        save();
      } catch (error) {
        if (!signal.aborted) this.#options.failed(error);
        // The report reads all words again, so a part that failed is only late.
        this.#retryAt = Date.now() + RETRY_NOTES_MS;
      } finally {
        this.#taking = null;
      }
    })();
  }

  /** Waits for a part that the model still reads, so that no two calls change the notes. */
  async settled(): Promise<void> {
    await this.#taking;
  }

  async catchUp(): Promise<string[]> {
    const { model } = this.#options;
    const lines = this.#shared().filter(({ start }) => start > this.notes.through).map(({ speaker, text }) => [speaker, text]);
    const { topics, notes } = this.notes;
    if (!lines.length && !notes.length) return ['Nobody has said anything yet.'];
    const { signal } = this.#sharing;
    this.hasAsked = true;
    const { points } = await askModel(model(), CATCH_UP, { notes: { topics, notes }, lines }, CaughtUp, within(signal));
    signal.throwIfAborted();
    return points;
  }
}
