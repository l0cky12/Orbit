import { flag, object, oneOf, text } from "../../lib/parse";
import { parseModelChoice, selectionOf } from "../providers/catalog";
import type { ModelChoice, Selection } from "../providers/types";

export const INSTRUCTIONS = ["builtin", "custom"] as const;

export interface Cleanup {
  readonly on: boolean;
  readonly instructions: (typeof INSTRUCTIONS)[number];
  readonly custom: string;
  readonly cue: string;
  readonly model?: ModelChoice;
}

export const MAX_CUE = 60;
export const MAX_INSTRUCTIONS = 2_000;

export const firstCleanup: Cleanup = { on: false, instructions: "builtin", custom: "", cue: "scratch that" };

export const parseCleanup = object<Cleanup>(
  { on: flag, instructions: oneOf(INSTRUCTIONS), custom: text, cue: text },
  { model: parseModelChoice },
);

export interface SpokenText {
  readonly transcript: string;
  readonly draft: string;
  readonly words: readonly string[];
  readonly cue: string;
  readonly instructions?: string;
  readonly selection?: Selection;
}

/** agentd hides saved secrets in this text and sends only the end of it to the model. */
const DRAFT_CHARS = 20_000;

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
    draft: draft.slice(-DRAFT_CHARS).toWellFormed(),
    cue: cue.trim(),
    ...(own && { instructions: own }),
    ...(selection && { selection }),
  };
}
