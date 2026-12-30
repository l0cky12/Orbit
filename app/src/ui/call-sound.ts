import { heightOf } from "../core/voice/loudness";

/** The microphone reports about 20 times a second. An older level means that it stopped. */
const STALE_MS = 200;

let level = 0;
let heardAt = 0;
let voice: (() => number | null) | null = null;

/** How loud a call is right now, from 0 to 1. It stays out of the stores, because it changes with every frame. */
export const callSound = {
  you: () => (performance.now() - heardAt < STALE_MS ? level : 0),
  /** Null when the computer's own voice speaks, which does not tell how loud it is. */
  bot() {
    const rms = voice ? voice() : 0;
    return rms === null ? null : heightOf(rms);
  },
};

export function heard(rms: number) {
  level = heightOf(rms);
  heardAt = performance.now();
}

export const followVoice = (loudness: typeof voice) => {
  voice = loudness;
};
