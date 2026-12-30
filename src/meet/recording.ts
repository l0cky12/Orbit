import { randomUUID } from 'node:crypto';
import type { Provider } from '../provider.js';
import type { Secrets } from '../secrets.js';
import { asksToLeave, MeetingNotes, spokenQuestions, type Caption } from './notes.js';
import { recap, type Result } from './recap.js';

const CHECK_MS = 5_000;
/** The desktop app reports at least every few seconds. Count checks, not time, because the computer can sleep in between. */
const MISSED_CHECKS = 9;
const CHECKPOINT_MS = 10_000;
const LONGEST_MS = 8 * 60 * 60_000;
const SILENT_MS = 60 * 60_000;

type Options = {
  name: string;
  /** The program whose sound is recorded, or null for everything the computer plays. */
  app: string | null;
  model: (() => Provider) | null;
  secrets: Pick<Secrets, 'redact'>;
  checkpoint: (notes: string, captions: string) => void;
};
/** What the desktop app heard since its last report. A line with a known id replaces the earlier one. */
export type Heard = { captions: Caption[]; hearsMeeting: boolean; hearsYou: boolean; gap: boolean };

/** Notes of a call that the user is in. The desktop app records and transcribes it, and only words arrive here. */
export class Recording {
  readonly id = randomUUID();
  readonly startedAt = new Date().toISOString();
  readonly #options: Options;
  readonly #notes: MeetingNotes;
  #finish!: (notice: string) => void;
  readonly #ended = new Promise<string>((resolve) => { this.#finish = resolve; });
  readonly #summary = new AbortController();
  #status: 'listening' | 'taking_notes' | 'leaving' | 'finishing' = 'listening';
  #missed = 0;
  #hears = { hearsMeeting: true, hearsYou: true };
  #hasGap = false;
  #lastWords = Date.now();
  #lastSave = Date.now();
  #isMuted = false;
  isForgotten = false;

  constructor(options: Options) {
    this.#options = options;
    this.#notes = new MeetingNotes(options.secrets);
  }

  view() {
    const { name, app, model } = this.#options;
    const { hearsMeeting, hearsYou } = this.#hears;
    return {
      id: this.id, startedAt: this.startedAt, name, code: '', status: this.#status, recording: { app },
      chat: 'off', useModel: !!model, muted: this.#isMuted, count: this.#notes.count, recent: this.#notes.recent(),
      warning: this.#missed > 2 ? 'Waiting for the recorder to respond.'
        : !hearsMeeting ? `${app ?? 'This computer'} is not playing any sound yet. Join the call there.`
        : !hearsYou && !this.#isMuted ? 'Your microphone is not available. Skydocked is still recording the others.' : '',
    };
  }

  /** False when the recording is over, which tells the desktop app to stop. */
  hear({ captions, gap, ...hears }: Heard): boolean {
    if (this.#status !== 'listening' && this.#status !== 'taking_notes') return false;
    this.#missed = 0;
    this.#hears = hears;
    this.#hasGap ||= gap;
    this.#notes.add(captions);
    const now = Date.now();
    if (this.#notes.count) this.#status = 'taking_notes';
    if (this.#notes.full) this.#end('The notes reached their text limit, so the recording stopped.');
    else if (captions.some(({ text }) => spokenQuestions(this.#options.name, text).some(asksToLeave))) this.#end('Someone in the call asked to stop the recording.');
    if (captions.length) this.#lastWords = now;
    if (captions.length && now - this.#lastSave >= CHECKPOINT_MS) {
      this.#options.checkpoint(this.#notes.excerpts(), this.#notes.transcript());
      this.#lastSave = now;
    }
    return true;
  }

  leave() {
    this.#end('');
  }

  /** The desktop app stops the microphone. This only shows it. */
  mute(on: boolean): boolean {
    this.#isMuted = on;
    return true;
  }

  skipSummary(): boolean {
    if (this.#status !== 'finishing') return false;
    this.#summary.abort();
    return true;
  }

  stop() {
    this.leave();
    this.#summary.abort();
  }

  #end(notice: string) {
    if (this.#status === 'leaving' || this.#status === 'finishing') return;
    this.#status = 'leaving';
    this.#finish(notice);
  }

  async run(): Promise<Result> {
    const started = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      if (++this.#missed >= MISSED_CHECKS) this.#end('Skydocked lost contact with the recorder. The notes end there.');
      else if (now - started >= LONGEST_MS) this.#end('The recording stopped after eight hours. Notes cover that time only.');
      else if (now - this.#lastWords >= SILENT_MS) this.#end('Nobody spoke for an hour, so the recording stopped.');
    }, CHECK_MS);
    const reason = await this.#ended;
    clearInterval(timer);
    this.#status = 'finishing';
    const notice = [reason, this.#hasGap && 'Some words may be missing.'].filter(Boolean).join(' ');
    if (!this.#notes.count) return { notes: '', summary: false, notice: notice || 'Nobody spoke during the recording.' };
    const { name, model, checkpoint } = this.#options;
    return recap(this.#notes, notice, { name, model, checkpoint, cancel: this.#summary.signal });
  }
}
