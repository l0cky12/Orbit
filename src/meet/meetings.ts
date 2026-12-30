import type { Db } from '../db.js';
import { HttpError } from '../http.js';
import type { Logger } from '../logger.js';
import type { Agent } from '../multi-agent/roster.js';
import type { Providers } from '../providers.js';
import type { Secrets } from '../secrets.js';
import type { AvatarSource } from './avatar-video.js';
import type { MeetBrowser } from './browser.js';
import { Meeting, type News, type Result } from './meeting.js';
import { isIntegrated, type GuestEntry } from './tab.js';

type Options = {
  db: Db;
  browser: MeetBrowser;
  guestEntry?: GuestEntry | undefined;
  providers: Pick<Providers, 'resolve'>;
  secrets: Pick<Secrets, 'redact' | 'redactDeep'>;
  logger: Logger;
};
type Start = { code: string; avatarFrame?: AvatarSource; entry?: GuestEntry; signedIn: boolean; replies: boolean; useModel: boolean };
type Row = { id: string; startedAt: string; finishedAt: string; notice: string; summary: number; hasNotes: number };
const STOPPED = 'The meeting stopped unexpectedly. These notes may be incomplete.';
const ACCOUNT_MS = 10 * 60_000;
const missing = () => new HttpError(404, 'This meeting is no longer available.');

/** Only chat invitations carry a private destination for the recap. */
export class Meetings {
  readonly #options: Options;
  readonly #calls = new Map<string, { meeting: Meeting; done: Promise<void> }>();
  readonly #logins = new Map<string, { controller: AbortController; done: Promise<void> }>();
  readonly #clearing = new Map<string, Promise<void>>();
  readonly #errors = new Map<string, string>();
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
    options.db.exec(`
      CREATE TABLE IF NOT EXISTS meet_notes (
        id TEXT PRIMARY KEY, bot TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
        notes TEXT NOT NULL DEFAULT '', captions TEXT NOT NULL DEFAULT '',
        summary INTEGER NOT NULL DEFAULT 0, notice TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE TABLE IF NOT EXISTS meet_chats (id TEXT PRIMARY KEY REFERENCES meet_notes(id) ON DELETE CASCADE, session TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS meet_by_bot ON meet_notes(bot, started_at DESC);
    `);
    options.db.prepare('UPDATE meet_notes SET finished_at = ?, notice = ? WHERE finished_at IS NULL')
      .run(new Date().toISOString(), 'Skydocked stopped before the meeting finished. These notes may be incomplete.');
  }

  view(bot: string) {
    const { db, browser, secrets, guestEntry = browser.canHideGuest ? 'assistedBackground' : browser.guestElectron ? 'integrated' : 'automaticChrome' } = this.#options;
    const history = db.prepare<[string], Row>(`
      SELECT id, started_at AS startedAt, finished_at AS finishedAt, notice, summary, notes <> '' AS hasNotes
      FROM meet_notes WHERE bot = ? AND finished_at IS NOT NULL ORDER BY started_at DESC, rowid DESC
    `).all(bot).map((entry) => ({ ...entry, summary: !!entry.summary, hasNotes: !!entry.hasNotes }));
    return {
      available: browser.available, guestWindow: !!browser.guestWindow, canSignIn: browser.canSignIn, hasProfile: browser.hasProfile(bot),
      ...(browser.guestWindow && { guestEntry, guestElectron: !!browser.guestElectron, integrated: !!browser.guestElectron, integratedAssisted: !!browser.guestElectron, assistedBackground: !!browser.canHideGuest }),
      ...(browser.supportsAvatarVideo && { supportsAvatarVideo: true, supportsAvatarMotion: true }),
      signingIn: this.#logins.has(bot), error: this.#errors.get(bot) ?? '',
      active: secrets.redactDeep(this.#calls.get(bot)?.meeting.view() ?? null), history,
    };
  }

  read(bot: string, id: string) {
    const { db, secrets } = this.#options;
    const row = db.prepare<[string, string], { notes: string; captions: string }>(
      'SELECT notes, captions FROM meet_notes WHERE bot = ? AND id = ? AND finished_at IS NOT NULL',
    ).get(bot, id);
    if (!row) throw missing();
    return { notes: secrets.redact(row.notes), captions: secrets.redact(row.captions) };
  }

  remove(bot: string, id: string) {
    const { changes } = this.#options.db.prepare('DELETE FROM meet_notes WHERE bot = ? AND id = ? AND finished_at IS NOT NULL').run(bot, id);
    if (!changes) throw missing();
  }

  #idle(bot: string) {
    if (this.#closed) throw new HttpError(503, 'Skydocked is closing.');
    if (this.#clearing.has(bot)) throw new HttpError(409, 'Skydocked is still clearing this Bot’s last meeting. Try again in a moment.');
    if (this.#logins.has(bot)) throw new HttpError(409, 'Close the Google sign-in window first.');
    if (this.#calls.has(bot)) throw new HttpError(409, 'This Bot is already in a meeting. Leave it first.');
    this.#errors.delete(bot);
    return this.#options.browser;
  }

  inChat(id: string, session: string) {
    return !!this.#options.db.prepare('SELECT 1 FROM meet_chats WHERE id = ? AND session = ?').get(id, session);
  }

  signIn(bot: string) {
    const browser = this.#idle(bot);
    if (!browser.canSignIn) throw new HttpError(409, 'Google sign-in needs Chrome or Chromium on a Linux desktop.');
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(ACCOUNT_MS);
    const done = browser.signIn(bot, AbortSignal.any([controller.signal, timeout]))
      .catch(() => {
        if (!controller.signal.aborted) this.#errors.set(bot, timeout.aborted
          ? 'Google sign-in timed out. Try again and close the window when you finish.'
          : 'Could not open Google sign-in. Check that Chrome can open on this desktop.');
      })
      .finally(() => this.#logins.delete(bot));
    this.#logins.set(bot, { controller, done });
  }

  disconnect(bot: string) {
    this.#idle(bot).disconnect(bot);
  }

  /** `news` tells the chat that sent the Bot. A call that the user started in the meeting window stays out of the chat. */
  join(agent: Agent, { code, signedIn, replies, useModel, entry, avatarFrame }: Start, news?: News & { ended(result: Result): void }): string {
    const bot = agent.id;
    const browser = this.#idle(bot);
    if (!browser.available) throw new HttpError(409, 'There is no browser for Bots on this computer yet. Set one up, then join the meeting.');
    if (signedIn && !browser.hasProfile(bot)) throw new HttpError(409, 'Sign in with the Bot’s Google account first.');
    // The card sends its selected entry explicitly. Older clients that omit
    // it still require a human click unless the owner configured automation.
    const { db, providers, secrets, guestEntry = 'assisted' } = this.#options;
    const windowInvite = news && browser.guestWindow && !signedIn;
    if (entry && !windowInvite) throw new HttpError(409, 'Entry selection needs a local guest window invitation.');
    if (entry && entry !== 'manual' && guestEntry === 'manual') throw new HttpError(409, 'This desktop requires manual entry.');
    const method = windowInvite ? entry ?? guestEntry : 'manual';
    if (isIntegrated(method) && !browser.guestElectron) throw new HttpError(409, 'The integrated private browser needs Electron on this computer.');
    if (method === 'assistedBackground' && !browser.canHideGuest) throw new HttpError(409, 'Skydocked can only keep Chrome out of sight on Hyprland. Choose Assisted instead.');
    if (avatarFrame && (!browser.supportsAvatarVideo || signedIn)) {
      throw new HttpError(409, 'Avatar video needs a signed-out guest and Bubblewrap on Linux.');
    }
    const name = agent.name.replace(/\s+/g, ' ').trim().slice(0, 40);
    const meeting = new Meeting({
      bot, browser, secrets, logger: this.#options.logger,
      join: { code, name, signedIn, replies, ...(avatarFrame && { avatarFrame }), ...(method !== 'manual' && { entry: method }) },
      ...(news && { news }),
      model: useModel ? () => providers.resolve(agent.selection) : null,
      checkpoint: (notes, captions) => db.prepare('UPDATE meet_notes SET notes = ?, captions = ? WHERE id = ?').run(notes, captions, meeting.id),
    });
    db.prepare('INSERT INTO meet_notes (id, bot, started_at) VALUES (?, ?, ?)').run(meeting.id, bot, meeting.startedAt);
    if (news) db.prepare('INSERT INTO meet_chats (id, session) VALUES (?, ?)').run(meeting.id, news.session);
    const done = meeting.run()
      .then((result) => {
        this.#finish(meeting, result);
        return result;
      })
      .catch(() => {
        this.#errors.set(bot, 'The meeting stopped unexpectedly. Skydocked could not finish the notes.');
        this.#options.logger.error('could not finish Google Meet notes');
        db.prepare('UPDATE meet_notes SET finished_at = ?, notice = ? WHERE id = ?')
          .run(new Date().toISOString(), STOPPED, meeting.id);
        return { notes: '', notice: STOPPED, summary: false };
      })
      .then((result) => {
        this.#calls.delete(bot);
        // A removed Bot has no chat any more.
        if (!meeting.isForgotten) news?.ended(result);
      });
    this.#calls.set(bot, { meeting, done });
    return meeting.id;
  }

  #finish(meeting: Meeting, { notes, notice, summary }: Result) {
    this.#options.db.prepare('UPDATE meet_notes SET notes = ?, summary = ?, notice = ?, finished_at = ? WHERE id = ?')
      .run(notes, Number(summary), notice, new Date().toISOString(), meeting.id);
  }

  active(bot: string, id: string) {
    const call = this.#calls.get(bot);
    if (!call || call.meeting.id !== id) throw missing();
    return call.meeting;
  }

  beforeMove() {
    if (this.#calls.size || this.#logins.size) {
      throw new HttpError(409, 'Leave Google Meet and close any Bot sign-in windows before moving to Skydocked Home.');
    }
  }

  forget(bot: string) {
    const call = this.#calls.get(bot);
    const login = this.#logins.get(bot);
    if (call) {
      call.meeting.isForgotten = true;
      call.meeting.stop();
    }
    login?.controller.abort();
    this.#errors.delete(bot);
    this.#options.db.prepare('DELETE FROM meet_notes WHERE bot = ?').run(bot);
    const cleared = Promise.all([call?.done, login?.done]).then(() => this.#options.browser.disconnect(bot))
      .catch(() => this.#options.logger.error('could not remove the Google Meet profile of a deleted Bot'))
      .finally(() => this.#clearing.delete(bot));
    this.#clearing.set(bot, cleared);
  }

  async close() {
    this.#closed = true;
    const calls = [...this.#calls.values()];
    const logins = [...this.#logins.values()];
    for (const { meeting } of calls) meeting.stop();
    for (const { controller } of logins) controller.abort();
    await Promise.all([...calls, ...logins].map(({ done }) => done).concat(...this.#clearing.values()));
  }
}
