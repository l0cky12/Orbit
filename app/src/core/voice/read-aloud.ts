export type HostedSpeech = "xai" | "gemini";

export const SPEECH_PROVIDERS = ["off", "system", "xai", "gemini"] as const satisfies readonly ("off" | "system" | HostedSpeech)[];
export type SpeechProvider = (typeof SPEECH_PROVIDERS)[number];

/** The voice of the computer needs no account and sends nothing, so reading aloud works from the start. */
export const firstSpeech: SpeechProvider = "system";

export interface Passage {
  readonly start: number;
  readonly end: number;
}

/** A passage is spoken and highlighted as one, so it is a few short sentences at most. */
const PASSAGE_CHARS = 240;

function splitLong({ start, end }: Passage, text: string): readonly Passage[] {
  if (end - start <= PASSAGE_CHARS) return [{ start, end }];
  const space = text.lastIndexOf(" ", start + PASSAGE_CHARS);
  const middle = space > start ? space : start + PASSAGE_CHARS;
  return [{ start, end: middle }, ...splitLong({ start: middle, end }, text)];
}

export function passagesOf(text: string): readonly Passage[] {
  const sentences = [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)]
    .flatMap(({ index, segment }) => splitLong({ start: index, end: index + segment.length }, text));
  const passages: Passage[] = [];
  for (const sentence of sentences) {
    const before = passages.at(-1);
    if (before && sentence.end - before.start <= PASSAGE_CHARS) passages[passages.length - 1] = { start: before.start, end: sentence.end };
    else passages.push(sentence);
  }
  return passages.filter(({ start, end }) => /[\p{L}\p{N}]/u.test(text.slice(start, end)));
}
