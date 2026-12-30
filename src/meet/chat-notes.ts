import type { Engine } from '../engine.js';
import type { EventLog } from '../events.js';

type Post = { sessionId: string; text: string; meetingId?: string | undefined };

/** Puts what a call has to say into the chat that sent the Bot there, after any answer that the Bot is still writing. */
export class ChatNotes {
  readonly #engine: Pick<Engine, 'note'>;
  readonly #stop: () => void;
  #posts: Post[] = [];

  constructor(engine: Pick<Engine, 'note'>, log: Pick<EventLog, 'subscribe'>) {
    this.#engine = engine;
    this.#stop = log.subscribe((sessionId) => {
      if (this.#posts.some((post) => post.sessionId === sessionId)) queueMicrotask(() => this.#flush());
    });
  }

  post(sessionId: string, text: string, meetingId?: string): void {
    this.#posts.push({ sessionId, text, meetingId });
    this.#flush();
  }

  close(): void {
    this.#stop();
    this.#posts = [];
  }

  #flush(): void {
    const posts = this.#posts;
    this.#posts = [];
    for (const post of posts) {
      const isBehind = this.#posts.some(({ sessionId }) => sessionId === post.sessionId);
      if (isBehind || this.#engine.note(post.sessionId, post.text, { kind: 'meeting', ...(post.meetingId && { meetingId: post.meetingId }) }) === 'busy') this.#posts.push(post);
    }
  }
}
