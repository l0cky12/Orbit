import { flag, object, oneOf, text } from "../../lib/parse";
import { parseModelChoice, selectionOf } from "../providers/catalog";
import type { ModelChoice, Selection } from "../providers/types";

export const INSTRUCTIONS = ["builtin", "custom"] as const;

export interface Cleanup {
  readonly on: boolean;
  readonly instructions: (typeof INSTRUCTIONS)[number];
  /** Kept while the built-in instructions are chosen, so a switch back does not lose them. */
  readonly custom: string;
  /** What the speaker says to take back words. Commas separate several cues. */
  readonly cue: string;
  /** Without one, the model of the chat cleans up its dictation. */
  readonly model?: ModelChoice;
}

export const MAX_CUE = 60;
export const MAX_INSTRUCTIONS = 2_000;

export const firstCleanup: Cleanup = { on: false, instructions: "builtin", custom: "", cue: "scratch that" };

export const parseCleanup = object<Cleanup>(
  { on: flag, instructions: oneOf(INSTRUCTIONS), custom: text, cue: text },
  { model: parseModelChoice },
);

/** Everything that leaves for the cleanup model. The audio is not part of it. */
export interface SpokenText {
  readonly transcript: string;
  readonly draft: string;
  readonly words: readonly string[];
  readonly cue: string;
  readonly instructions?: string;
  readonly selection?: Selection;
}

const NEARBY_CHARS = 1_000;

interface Spoken {
  readonly transcript: string;
  readonly draft: string;
  readonly words: readonly string[];
  readonly chatModel: Selection | undefined;
}

export function spokenText({ instructions, custom, cue, model }: Cleanup, { transcript, draft, words, chatModel }: Spoken): SpokenText {
  const own = instructions === "custom" && custom.trim();
  const selection = model ? selectionOf(model) : chatModel;
  return {
    transcript, words,
    draft: draft.slice(-NEARBY_CHARS).toWellFormed(),
    cue: cue.trim(),
    ...(own && { instructions: own }),
    ...(selection && { selection }),
  };
}
