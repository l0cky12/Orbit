import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { MeetingSource } from '../events.js';
import type { GoogleApps } from '../google/apps.js';
import { labelOf } from '../hosted-providers.js';
import { HttpError } from '../http.js';
import { describeError } from '../log-fields.js';
import { startAttempt, type Attempt, type Logger } from '../logger.js';
import type { Agent } from '../multi-agent/roster.js';
import { defaults, reviewAction } from '../permissions.js';
import { findCliTool, type Providers } from '../providers.js';
import type { Recalled } from '../recalled.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';
import type { ToolRegistry } from '../tools.js';
import { callsNow } from './calendar.js';
import { asksPrivacyBeside, commandIn, linkOf, privacyIn, type Command } from './commands.js';
import { isOld, MeetingStore, type Listed, type Meeting } from './meeting-store.js';
import { Recording, type Heard } from './recording.js';
import { reportOf } from './report.js';
import { noNotes } from './running-notes.js';
import type { SavedProfiles } from './saved-profiles.js';
import { clock, sharedOf, Transcript, type Line } from './transcript.js';

/** How long a claim of the desktop app may wait. Its next claim follows at once. */
const CLAIM_MS = 25_000;
const CLAIMED_WITHIN_MS = 6_000;
/** A big speech model takes a while to load. */
const BEGINS_WITHIN_MS = 90_000;
const RULES_WITHIN_MS = 60_000;
const LATEST_WORDS = 8;
const JUST_NOW_MS = 60 * 60_000;

const SAYS = {
  denied: 'Your permission settings do not let me record calls.',
  rules: 'I couldn’t check this against your Never allow rules, so I didn’t join. Try again in a moment.',
  busy: 'I’m already recording a call. Say “stop recording” first.',
  closed: 'I can’t record, because the Skydocked app is not open on this computer. Open it, then ask me again.',
  silent: 'The recording did not start, because the recorder did not answer. Ask me again. If it keeps happening, restart Skydocked.',
  noCalendar: 'Which call? Paste its Google Meet link. I can’t see a calendar, so I can’t look it up.',
  noCall: 'Which call? Paste its Google Meet link. Your calendar has no Google Meet call right now.',
  private: 'This call stays on this computer, and I won’t write a report. You can read the transcript when it ends.',
  setting: 'Your settings keep every call on this computer. Change that in Settings under Meetings first.',
  gone: 'Skydocked closed during your call, so the recording ended early.',
  unwritten: 'Skydocked closed before the report of your call was ready.',
} as const;
const FAILED = {
  no_model: 'I can’t record it, because there is no speech model on this computer. Choose one in Settings under Voice, then ask me again.',
  no_sound_tools: 'I can’t record it, because pactl or parec is missing. Install the PulseAudio tools (libpulse), then ask me again.',
  other: 'The recording did not start.',
} as const;
export type FailReason = keyof typeof FAILED;

type Start = {
  id: string; bot: Agent; session: string; link: string | null; isLocal: boolean; title: string | null; guests: string[];
  isMuted: boolean; startedAt: string; state: 'checking' | 'offered' | 'claimed'; timer?: NodeJS.Timeout;
  log: Attempt;
};
type Live = { meeting: Meeting; recording: Recording; transcript: Transcript; log: Attempt };

type Options = {
  db: Db;
  providers: Pick<Providers, 'resolve' | 'reviewerFor' | 'configured'>;
  tools: Pick<ToolRegistry, 'ruleFor' | 'permissions'>;
  google: Pick<GoogleApps, 'connected' | 'connection' | 'watchedRequestsFor'>;
  profiles: SavedProfiles;
  reviewer: Selection | null | undefined;
  secrets: Pick<Secrets, 'redact' | 'redactDeep'>;
  logger: Logger;
  /** How long the desktop app has to take a start. */
  claimedWithinMs?: number | undefined;
  bots: { get(id: string): Agent | null; list(): readonly Agent[] };
  say(session: string, text: string, from?: Omit<MeetingSource, 'kind'>): void;
};

const missing = () => new HttpError(404, 'This meeting is no longer on this computer.');
const over = () => new HttpError(409, 'This recording is over.');
const KEEP = { kind: 'local', on: true, always: false } as const;
const REFERENCE = /^\[recorded call ([0-9a-f-]{36})( and the list of calls)?\]$/;
const HERE_ONLY = 'The user keeps this call on this computer, so you may not read it. They can open it in Settings under Meetings.';
const spoken = (lines: readonly Line[]) => lines.map(({ start, speaker, text }) => `${clock(start)} ${speaker}: ${text}`).join('\n');
const nameOf = (bot: Agent) => bot.name.replace(/\s+/g, ' ').trim().slice(0, 40);

/**
 * The calls that the user recorded. `#begin` starts every one of them, and only what the user typed
 * leads there. One call is recorded at a time, because there is one user at this computer.
 */
export class Recordings {
  readonly #options: Options;
  readonly #store: MeetingStore;
  readonly #writing = new Map<string, AbortController>();
  readonly #work = new Set<Promise<void>>();
  readonly #waiting = new Set<() => void>();
  readonly #cutOff: Meeting[];
  #start: Start | null = null;
  #live: Live | null = null;
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
    this.#store = new MeetingStore(options.db);
    this.#cutOff = this.#store.unfinished().map((meeting) => this.#closeUnfinished(meeting));
  }

  /** The words are kept, and the user can ask for the report. */
  #closeUnfinished(meeting: Meeting): Meeting {
    const isCut = !meeting.endedAt;
    meeting.endedAt ??= new Date(Date.parse(meeting.startedAt) + (meeting.body.lines.at(-1)?.end ?? 0)).toISOString();
    if (!meeting.head.isLocal) meeting.head.outcome = 'failed';
    if (isCut) meeting.notice = SAYS.gone;
    this.#store.save(meeting);
    return meeting;
  }

  /** Tells the chats about the calls that a crash or a restart cut off. */
  recover(): void {
    for (const { id, session, head, notice } of this.#cutOff.splice(0)) {
      const what = notice === SAYS.gone ? SAYS.gone : SAYS.unwritten;
      this.#options.say(session, head.isLocal ? what : `${what} Choose “Try again” to have it written.`, { meeting: id });
    }
  }

  /** From the request until the report is there. An update waits for it, because a restart would end the recording. */
  get isWorking(): boolean {
    return this.#start !== null || this.#live !== null || this.#writing.size > 0;
  }

  get keepLocal(): boolean {
    return this.#store.keepsLocalSince !== null;
  }

  setKeepLocal(on: boolean): void {
    this.#store.setKeepLocal(on);
    if (!on) return;
    if (this.#start) this.#start.isLocal = true;
    if (this.#live) this.#switch(this.#live, true);
    for (const id of this.#writing.keys()) this.#withhold(id);
  }

  /**
   * Answers a message that the user typed in the Bot's own chat, or gives null to leave it to the Bot. No model decides
   * here, and none runs, so nothing that a model has read can start a recording.
   */
  message(bot: Agent, text: string): string | null {
    const running = this.#start?.bot.id ?? this.#live?.meeting.bot;
    const command = commandIn(text, bot.name) ?? (running ? privacyIn(text, running === bot.id) : null);
    if (command) return this.obey(bot, command);
    if (asksPrivacyBeside(text, running ? (running === bot.id ? 'this Bot' : 'another Bot') : null)) {
      const answer = this.obey(bot, KEEP);
      if (answer) this.#options.say(bot.sessionId, answer);
    }
    return null;
  }

  /** The answer for the chat, or null when there is nothing to do it with. */
  obey(bot: Agent, command: Command): string | null {
    if (command.kind === 'join') return this.join(bot, command.codes, command.isLocal);
    if (command.kind === 'record') return this.#begin(bot, null, command.isLocal);
    if (command.kind !== 'local' && command.kind !== 'write' && command.isLocal) {
      const answers = [this.obey(bot, KEEP), this.obey(bot, { ...command, isLocal: false })];
      return answers.filter(Boolean).join(' ') || null;
    }
    if (command.kind === 'local' && command.always) {
      this.setKeepLocal(command.on);
      return command.on ? 'From now on, every call stays on this computer. You get the transcript, no words go to a model, and there is no report.' : 'New calls get a report again. The words go to the model of the Bot that you ask.';
    }
    if (command.kind === 'write') {
      const id = this.#store.latest(bot.sessionId, 'failed');
      if (!id) return null;
      if (!this.keepLocal) this.write(id);
      return this.keepLocal ? 'Your settings keep every call on this computer, so no model may write a report.' : 'I’m writing the report again.';
    }
    if (this.#start && command.kind !== 'catch-up') return this.#obeyEarly(this.#start, command);
    const live = this.#live;
    if (!live) {
      if (command.kind !== 'local' || !command.on) return null;
      const writing = this.#store.latest(bot.sessionId, 'writing');
      const last = this.#store.list().find((meeting) => meeting.bot === bot.id);
      // Later, "keep it on this computer" is about something else.
      const id = writing ?? (last && !last.isLocal && Date.now() - Date.parse(last.endedAt ?? '') < JUST_NOW_MS ? last.id : undefined);
      if (!id) return null;
      this.#withhold(id);
      return writing ? 'I stopped writing the report. The transcript stays on this computer.' : 'Your last call stays on this computer from now on. I can’t read it any more, and you still can.';
    }
    const { recording } = live;
    if (command.kind === 'stop') {
      recording.stop('');
      return recording.isLocal ? 'I stopped recording.' : 'I stopped recording. The report follows here in a few minutes.';
    }
    if (command.kind === 'mute') {
      recording.mute(command.on);
      return command.on ? 'I stopped listening to your microphone. The people in the call still hear you, unless you mute yourself there too.' : 'I’m listening to your microphone again.';
    }
    if (command.kind === 'local') {
      if (command.on === recording.isLocal) return command.on ? 'This call already stays on this computer.' : 'The words of this call already go to your model.';
      if (!command.on && this.keepLocal) return SAYS.setting;
      this.#switch(live, command.on);
      if (command.on) return recording.hasAsked ? `${SAYS.private} What was said until now may already have gone to ${this.#providerOf(bot)}.` : SAYS.private;
      return `What is said from now on goes to ${this.#providerOf(bot)} for a report. What was said before stays on this computer.`;
    }
    this.#track(this.#catchUp(live));
    return recording.isLocal ? 'This call stays on this computer, so no model has read it. Here are the latest words.' : 'One moment, I’m reading my notes.';
  }

  /** The recording has not begun, so the wish waits for it. */
  #obeyEarly(start: Start, command: Extract<Command, { kind: 'stop' | 'mute' | 'local' }>): string {
    if (command.kind === 'stop') {
      this.#cancel();
      return 'I stopped before the recording began.';
    }
    if (command.kind === 'mute') {
      start.isMuted = command.on;
      return command.on ? 'I won’t listen to your microphone.' : 'I’ll listen to your microphone too.';
    }
    if (!command.on && this.keepLocal) return SAYS.setting;
    start.isLocal = command.on;
    return command.on ? SAYS.private : `The words of this call go to ${this.#providerOf(start.bot)} for a report.`;
  }

  /** Without a code, the one call that the calendar has now. */
  join(bot: Agent, codes: readonly string[], isLocal: boolean): string {
    if (codes.length > 1 && !this.#start && !this.#live) return 'That message has more than one call. Send me the link of the one to join.';
    return this.#begin(bot, codes[0] ?? 'calendar', isLocal);
  }

  #begin(bot: Agent, code: string | null, isLocal: boolean): string {
    if (this.#closed) return SAYS.silent;
    // Which call they mean does not matter. The one that is recorded is the only one whose words can still go out.
    if (isLocal && (this.#start || this.#live)) return `${this.obey(bot, KEEP)} ${SAYS.busy}`;
    if (this.#options.tools.ruleFor('join_meeting') === 'deny') return SAYS.denied;
    if (this.#start || this.#live) return SAYS.busy;
    const start: Start = {
      id: randomUUID(), bot, session: bot.sessionId, link: code && code !== 'calendar' ? linkOf(code) : null, isLocal: isLocal || this.keepLocal,
      title: null, guests: [], isMuted: false, startedAt: new Date().toISOString(), state: 'checking',
      log: startAttempt(this.#options.logger, 'meeting', { service: 'recorder' }),
    };
    this.#start = start;
    this.#track(this.#prepare(start, code));
    return code === null ? 'I’m starting the recording.' : code === 'calendar' ? 'I’m looking for the call on your calendar.' : 'I’m opening the call.';
  }

  async #prepare(start: Start, code: string | null): Promise<void> {
    const { google, tools, say } = this.#options;
    const stop = (text: string, isFault = false) => {
      if (this.#start !== start) return;
      if (isFault) start.log.failed(text);
      else start.log.refused(text);
      this.#cancel();
      say(start.session, text);
    };
    const verdict = await this.#isAllowed(start);
    if (verdict !== 'allowed') return stop(verdict);
    // A link already says which call it is. The calendar only adds the title and the names, so nothing waits for it.
    const calls = callsNow(google, tools).catch((error: unknown) => {
      this.#options.logger.error('could not read the calendar for a recording', describeError(error));
      return null;
    });
    if (code === 'calendar') {
      const found = await calls;
      const [call] = found ?? [];
      if (!found) return stop(SAYS.noCalendar);
      if (!call) return stop(SAYS.noCall);
      if (found.length > 1) return stop(`Which call? Paste its Google Meet link. Your calendar has ${found.length} calls right now.`);
      start.link = linkOf(call.code);
    }
    this.#track(calls.then((found) => {
      const call = found?.find((each) => linkOf(each.code) === start.link);
      if (!call) return;
      start.guests.push(...call.guests);
      start.title = call.title;
      // The recording can be faster than the calendar.
      if (this.#live?.meeting.id === start.id) this.#live.meeting.head.title = call.title;
    }));
    if (this.#start !== start) return;
    start.state = 'offered';
    start.log.step('offered');
    for (const wake of this.#waiting) wake();
    start.timer = setTimeout(() => stop(start.state === 'offered' ? SAYS.closed : SAYS.silent, true), this.#options.claimedWithinMs ?? CLAIMED_WITHIN_MS);
  }

  /** The user's own rules in words can forbid this. Their request already is the approval, so nothing else asks. */
  async #isAllowed({ bot, link }: Start): Promise<string> {
    const { tools, providers, secrets, reviewer } = this.#options;
    const settings = tools.permissions ?? defaults;
    if (!settings.neverAllow.length && !settings.neverAsk.some((rule) => /\bnever\s+allow\b/i.test(rule))) return 'allowed';
    const selection = settings.reviewer === undefined ? reviewer : settings.reviewer;
    try {
      const provider = providers.resolve(selection ?? (selection === null ? bot.selection : providers.reviewerFor(bot.selection)));
      const action = { name: 'join_meeting', input: { ...(link && { link }), records: 'the sound of the call and the microphone, on this computer' }, secret: false };
      const verdict = await reviewAction(provider, secrets.redactDeep(settings), action, ['Join this call now and record it.'], AbortSignal.timeout(RULES_WITHIN_MS));
      return verdict === 'unclear' ? SAYS.rules : verdict.match === 'block' ? SAYS.denied : 'allowed';
    } catch (error) {
      this.#options.logger.error('could not check a recording against the rules', describeError(error));
      return SAYS.rules;
    }
  }

  #cancel(): void {
    clearTimeout(this.#start?.timer);
    this.#start?.log.stopped();
    this.#start = null;
  }

  /** The desktop app waits here, which also tells that it is open. */
  async claim(signal: AbortSignal): Promise<{ id: string; link: string | null } | null> {
    const ends = Date.now() + CLAIM_MS;
    while (!signal.aborted && !this.#closed && (!this.#start || this.#start.state === 'checking') && Date.now() < ends) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', wake);
          this.#waiting.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, ends - Date.now());
        signal.addEventListener('abort', wake, { once: true });
        this.#waiting.add(wake);
      });
    }
    const start = this.#start;
    // A claimed start is given out again: the app claims the next one only after it began this one, so its page was loaded again.
    if (signal.aborted || !start || start.state === 'checking') return null;
    start.state = 'claimed';
    start.log.step('claimed');
    clearTimeout(start.timer);
    start.timer = setTimeout(() => {
      if (this.#start !== start) return;
      start.log.failed(SAYS.silent);
      this.#cancel();
      this.#options.say(start.session, SAYS.silent);
    }, BEGINS_WITHIN_MS);
    return { id: start.id, link: start.link };
  }

  #claimed(id: string): Start {
    const start = this.#start;
    if (start?.id !== id || start.state !== 'claimed') throw over();
    clearTimeout(start.timer);
    this.#start = null;
    return start;
  }

  fail(id: string, reason: FailReason, detail: string): void {
    const { session, link, log } = this.#claimed(id);
    log.failed(detail, { outcome: reason });
    // With another reason, the browser may not have opened the call either. The detail says it.
    this.#options.say(session, reason === 'other' ? [FAILED.other, detail].filter(Boolean).join(' ') : `${link ? 'I opened the call, but ' : ''}${FAILED[reason]}`);
  }

  begin(id: string, { app, hearsYou }: { app: string | null; hearsYou: boolean }): void {
    const start = this.#claimed(id);
    const { secrets, providers, say } = this.#options;
    const { bot, session, guests, title, isLocal, isMuted, log } = start;
    log.step('recording', { works: hearsYou });
    const provider = this.#providerOf(bot);
    const meeting = this.#store.add({ id, bot: bot.id, session, startedAt: new Date().toISOString() }, { title, isLocal, provider: isLocal ? null : provider }, guests);
    const transcript = new Transcript(secrets);
    const recording = new Recording({
      bot: nameOf(bot), app, transcript, isLocal, isMuted, hearsYou, guests, model: () => providers.resolve(bot.selection),
      save: () => this.#keep(live),
      failed: (error) => this.#options.logger.error('could not keep the notes of a call', { attempt: log.id, ...describeError(error) }),
    });
    const live: Live = { meeting, recording, transcript, log };
    this.#live = live;
    this.#track(recording.over.then((reason) => this.#ended(live, reason)));
    say(session, [
      `I’m recording${isLocal ? ' on this computer only' : ''}. The others in the call can’t see that, so please tell them.`,
      !isLocal && `The words go to ${provider} for your report. Say “keep it on this computer” to stop that.`,
      !hearsYou && 'I can’t hear your microphone, so your own words are missing until it is back.',
    ].filter(Boolean).join(' '));
  }

  hear(id: string, heard: Heard): { muted: boolean; stopping: boolean } {
    if (this.#live?.meeting.id !== id || this.#live.recording.state === 'over') throw over();
    return this.#live.recording.hear(heard);
  }

  /** The recorder has sent the last words. */
  finish(id: string): void {
    if (this.#live?.meeting.id !== id) throw over();
    this.#live.recording.stop('');
    this.#live.recording.finish();
  }

  #running(id: string): Live {
    if (this.#live?.meeting.id !== id) throw this.#store.find(id) ? over() : missing();
    return this.#live;
  }

  stop(id: string): void {
    if (this.#start?.id === id) return this.#cancel();
    this.#running(id).recording.stop('');
  }

  mute(id: string, on: boolean): void {
    if (this.#start?.id === id) this.#start.isMuted = on;
    else this.#running(id).recording.mute(on);
  }

  setLocal(id: string, on: boolean): void {
    if (!on && this.keepLocal) throw new HttpError(409, SAYS.setting);
    if (this.#start?.id === id) this.#start.isLocal = on;
    else if (on && this.#live?.meeting.id !== id && this.#store.get(id)) this.#withhold(id);
    else this.#switch(this.#running(id), on);
  }

  #switch(live: Live, on: boolean): void {
    if (on && !live.recording.isLocal) live.meeting.head.takenBackAt = new Date().toISOString();
    live.recording.keepLocal(on);
    this.#keep(live);
  }

  /** Takes a call back that is over, also while its report is written. */
  #withhold(id: string): void {
    this.#writing.get(id)?.abort();
    const meeting = this.#store.get(id);
    if (!meeting) return;
    const { head, body } = meeting;
    // A report that exists is the user's to keep. One that does not exist will not be written.
    meeting.head = { ...head, isLocal: true, provider: null, outcome: body.report ? head.outcome : 'none', takenBackAt: new Date().toISOString() };
    meeting.body = { ...body, notes: noNotes(), lines: body.lines.map((line) => ({ ...line, isShared: false })) };
    this.#store.save(meeting);
  }

  async #catchUp(live: Live): Promise<void> {
    const { meeting, recording, transcript } = live;
    const latest = () => transcript.recent(LATEST_WORDS).map(({ start, speaker, text }) => `${clock(start)} ${speaker}: ${text}`);
    let points: string[];
    try {
      points = recording.isLocal ? latest() : await recording.catchUp();
    } catch (error) {
      if (!recording.isLocal) this.#options.logger.error('could not say what was missed in a call', { attempt: live.log.id, ...describeError(error) });
      // The call turned private in the meantime, or the model failed. The latest words need no model.
      points = latest();
    }
    // The report of a call that ended in the meantime says more, and what the user chose for it since then must stand.
    if (recording.state === 'over') return;
    const id = meeting.body.catchUps.length + 1;
    meeting.body.catchUps.push({ id, at: new Date().toISOString(), points: points.length ? points : ['Nobody has said anything yet.'] });
    this.#keep(live);
    this.#options.say(meeting.session, 'What you missed so far', { meeting: meeting.id, catchUp: id });
  }

  /** The state that a crash may not lose. */
  #keep({ meeting, recording, transcript }: Live): void {
    meeting.body.lines = transcript.lines();
    meeting.body.notes = recording.notes;
    const { isLocal } = recording;
    Object.assign(meeting.head, { isLocal, provider: isLocal ? null : this.#providerOf(this.#options.bots.get(meeting.bot)), hasWords: transcript.count > 0 });
    this.#store.save(meeting);
  }

  async #ended(live: Live, reason: string): Promise<void> {
    const { meeting, recording, log } = live;
    await recording.settled();
    if (recording.isLost) log.failed(reason);
    else log.finished({ ...(reason && { reason }), works: !recording.hasGap });
    this.#keep(live);
    if (this.#live === live) this.#live = null;
    // The next start of Skydocked finds the row unfinished and tells the user.
    if (this.#closed || !this.#store.get(meeting.id)) return;
    meeting.endedAt = new Date().toISOString();
    meeting.notice = [reason, recording.hasGap && 'Some words of the call may be missing.'].filter(Boolean).join(' ');
    if (recording.isLocal) {
      this.#store.save(meeting);
      this.#options.say(meeting.session, 'The call is over. Its transcript stayed on this computer, so I wrote no report.', { meeting: meeting.id });
      return;
    }
    await this.#write(meeting);
  }

  /** Tries the report of a finished call again. */
  write(id: string): void {
    const meeting = this.#store.get(id);
    if (!meeting) throw missing();
    if (this.keepLocal) throw new HttpError(409, 'Your settings keep every call on this computer, so no model may write a report.');
    if (meeting.head.isLocal) throw new HttpError(409, 'This call stays on this computer, so no model may write its report.');
    if (this.#writing.has(id) || this.#live?.meeting.id === id) throw new HttpError(409, 'The report is already on its way.');
    if (meeting.head.outcome === 'ready') return;
    this.#track(this.#write(meeting));
  }

  async #write(meeting: Meeting): Promise<void> {
    const { providers, secrets, say, logger, bots } = this.#options;
    const { id, session, head, body } = meeting;
    const closing = new AbortController();
    this.#writing.set(id, closing);
    head.outcome = 'writing';
    this.#store.save(meeting);
    try {
      const bot = bots.get(meeting.bot);
      if (!bot) throw new Error('the Bot is gone');
      const { report } = await reportOf(body.lines, body.notes, {
        bot: nameOf(bot), invited: body.guests, provider: providers.resolve(bot.selection), signal: closing.signal,
        save: (notes) => {
          if (closing.signal.aborted) return;
          body.notes = notes;
          this.#store.save(meeting);
        },
      });
      if (closing.signal.aborted) return;
      body.report = secrets.redactDeep(report);
      head.outcome = 'ready';
      head.title ??= report.title;
    } catch (error) {
      if (closing.signal.aborted) return;
      logger.error('could not write the report of a call', describeError(error));
      head.outcome = 'failed';
    } finally {
      this.#writing.delete(id);
    }
    if (!this.#store.save(meeting)) return;
    say(session, head.outcome === 'ready' ? 'Here is the report of your call.' : 'I couldn’t write the report of your call. The transcript is saved, and you can try again.', { meeting: id });
  }

  #providerOf(bot: Agent | null): string {
    const kind = bot?.selection?.provider ?? this.#options.providers.configured;
    if (kind === 'fake') return 'the test model';
    return findCliTool(kind)?.name ?? (kind === 'openai-compatible' ? 'your model server' : labelOf(kind).name);
  }

  #view({ outcome, takenBackAt: _, ...meeting }: Listed) {
    const isWriting = outcome === 'writing';
    return { ...meeting, state: isWriting ? ('writing' as const) : ('done' as const), isMuted: false, warning: '', report: isWriting ? ('none' as const) : outcome };
  }

  #active() {
    if (this.#start) {
      const { id, bot, title, startedAt, isLocal, isMuted } = this.#start;
      return { id, bot: bot.id, title, startedAt, endedAt: null, state: 'starting' as const, isLocal, provider: isLocal ? null : this.#providerOf(bot), isMuted, warning: '', notice: '', report: 'none' as const, hasWords: false, recent: [] };
    }
    if (!this.#live) return null;
    const { meeting: { id, bot, startedAt, head }, recording, transcript } = this.#live;
    return {
      id, bot, title: head.title, startedAt, endedAt: null, state: recording.state === 'recording' ? ('recording' as const) : ('stopping' as const),
      isLocal: recording.isLocal, provider: head.provider, isMuted: recording.isMuted, warning: recording.warning, notice: '', report: 'none' as const, hasWords: transcript.count > 0, recent: transcript.recent(),
    };
  }

  overview() {
    const { secrets, profiles, bots } = this.#options;
    const active = this.#active();
    const history = this.#store.list().filter(({ id }) => id !== active?.id).map((meeting) => this.#view(meeting));
    return secrets.redactDeep({ active, history, keepLocal: this.keepLocal, profiles: profiles.list(bots) });
  }

  open(id: string) {
    const { secrets } = this.#options;
    const active = this.#active();
    if (active?.id === id) {
      const { recent: _, ...view } = active;
      return secrets.redactDeep({ ...view, content: null, lines: this.#live?.transcript.lines() ?? [], catchUps: this.#live?.meeting.body.catchUps ?? [], old: null });
    }
    const meeting = this.#store.find(id);
    if (!meeting) throw missing();
    const none = { content: null, lines: [], catchUps: [], old: null };
    if (isOld(meeting)) {
      // Notes without a summary were sorted by keywords. The words say more.
      const { summary, transcript, notes: _, ...about } = meeting;
      return secrets.redactDeep({ ...this.#view({ ...about, title: null, isLocal: summary === null, provider: null, outcome: 'none', hasWords: !!transcript }), ...none, old: { summary, transcript } });
    }
    const { head, body: { report, lines, catchUps }, session: _, ...about } = meeting;
    return secrets.redactDeep({ ...this.#view({ ...about, ...head }), ...none, content: report, lines, catchUps });
  }

  remove(id: string): void {
    if (this.#live?.meeting.id === id || this.#start?.id === id) throw new HttpError(409, 'Stop the recording first.');
    this.#writing.get(id)?.abort();
    if (!this.#store.remove(id)) throw missing();
  }

  removeProfile(id: string): void {
    this.#options.profiles.remove(id);
  }

  /** The lines that a reminder can quote. */
  read(bot: string, id: string): { notes: string } {
    const meeting = this.#store.find(id);
    if (meeting?.bot !== bot || !meeting.endedAt) throw missing();
    return { notes: this.#options.secrets.redact(isOld(meeting) ? meeting.notes : (meeting.body.report?.nextSteps.map(({ task }) => task).join('\n') ?? '')) };
  }

  /**
   * What the Bot asked to read, as a reference. The chat log is for good, so the words of a call never go into it: they
   * would outlive the meeting and the choice to keep it on this computer.
   */
  refer(bot: string, id: string | null): string {
    const live = this.#live?.meeting.bot === bot ? this.#live.meeting.id : undefined;
    const newest = () => this.#store.list().find((meeting) => meeting.bot === bot && !meeting.isLocal)?.id;
    const chosen = id ?? live ?? newest();
    if (!chosen) return 'There is no call that you may read.';
    if (chosen !== live && this.#store.find(chosen)?.bot !== bot) return 'There is no such call.';
    return `[recorded call ${chosen}${id ? '' : ' and the list of calls'}]`;
  }

  /** The words behind such a reference, as long as the Bot may read them, and when it last lost some of them. */
  recall(reference: string): Recalled {
    const [, id, hasList] = REFERENCE.exec(reference) ?? [];
    if (!id) return { output: reference, takenBackAt: null };
    const bot = this.#store.botOf(id);
    const live = this.#live?.meeting;
    const heads = [...this.#store.list(), ...(live ? [{ id: live.id, bot: live.bot, ...live.head }] : [])];
    const times = [this.#store.keepsLocalSince, this.#store.deletedAt(hasList ? { bot } : { id }), ...heads.filter((each) => (hasList ? each.bot === bot : each.id === id)).map((each) => each.takenBackAt)];
    return { output: this.#wordsOf(id, !!hasList), takenBackAt: times.reduce<string | null>((latest, at) => (at && at > (latest ?? '') ? at : latest), null) };
  }

  #wordsOf(id: string, hasList: boolean): string {
    if (this.keepLocal) return HERE_ONLY;
    if (this.#live?.meeting.id === id) return this.#recallLive(this.#live);
    const all = this.#store.list();
    const chosen = all.find((meeting) => meeting.id === id);
    if (!chosen) return 'This call was deleted.';
    if (chosen.isLocal) return HERE_ONLY;
    const { content, lines, old } = this.open(id);
    const mine = all.filter(({ bot, isLocal }) => bot === chosen.bot && !isLocal).slice(0, 20);
    return [
      hasList && `Past calls, newest first:\n${mine.map((meeting) => `${meeting.id} ${meeting.startedAt} ${meeting.title ?? ''}`).join('\n')}`,
      `Call ${id}, started ${chosen.startedAt}`,
      `Report:\n${content ? JSON.stringify(content) : old?.summary ?? 'There is no report.'}`,
      `Transcript:\n${old ? old.transcript : spoken(sharedOf(lines))}`,
    ].filter(Boolean).join('\n\n');
  }

  #recallLive({ recording, transcript }: Live): string {
    if (recording.isLocal) return HERE_ONLY;
    const { topics, notes, through } = recording.notes;
    return `The call still goes on. Notes so far:\n${JSON.stringify({ topics, notes })}\n\nWords after the notes:\n${spoken(sharedOf(transcript.lines()).filter(({ start }) => start > through))}`;
  }

  beforeMove(): void {
    if (this.#live || this.#start || this.#writing.size) throw new HttpError(409, 'Stop the recording and wait for its report before moving to Skydocked Home.');
  }

  /** The Bot was removed or started over. */
  forget(bot: string): void {
    if (this.#start?.bot.id === bot) this.#cancel();
    const live = this.#live;
    if (live?.meeting.bot === bot) {
      this.#live = null;
      live.recording.close();
    }
    const { profiles, logger } = this.#options;
    for (const [id, writing] of this.#writing) if (this.#store.get(id)?.bot === bot) writing.abort();
    this.#store.forget(bot);
    try {
      profiles.forget(bot);
    } catch (error) {
      logger.error('could not remove the Google profile of a deleted Bot', describeError(error));
    }
  }

  #track(work: Promise<void>): void {
    const done = work.catch((error: unknown) => this.#options.logger.error('a step of a recording failed', describeError(error))).finally(() => this.#work.delete(done));
    this.#work.add(done);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#cancel();
    for (const wake of this.#waiting) wake();
    for (const writing of this.#writing.values()) writing.abort();
    this.#live?.recording.close();
    await Promise.all(this.#work);
  }
}
