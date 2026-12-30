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

export interface CleanupSetup {
  readonly instructions?: string;
  readonly selection?: Selection;
}

export interface SpokenText extends CleanupSetup {
  readonly transcript: string;
  readonly draft: string;
  readonly words: readonly string[];
  readonly cue: string;
}

interface Spoken {
  readonly transcript: string;
  readonly draft: string;
  readonly words: readonly string[];
  readonly chatModel: Selection | undefined;
}

export function cleanupSetup({ instructions, custom, model }: Cleanup, chatModel: Selection | undefined): CleanupSetup {
  const own = instructions === "custom" && custom.trim();
  const selection = model ? selectionOf(model) : chatModel;
  return { ...(own && { instructions: own }), ...(selection && { selection }) };
}

export function spokenText(cleanup: Cleanup, { transcript, draft, words, chatModel }: Spoken): SpokenText {
  return { transcript, draft, words, cue: cleanup.cue.trim(), ...cleanupSetup(cleanup, chatModel) };
}
