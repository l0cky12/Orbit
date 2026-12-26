import type { OpenLine } from './calls.js';

/** Sends the caller's own sound back, which tests a connection until a voice engine answers calls. */
export const loopback: OpenLine = (_sessionId, caller) => ({ hear: (sound) => caller.say(sound), hangUp() {} });
