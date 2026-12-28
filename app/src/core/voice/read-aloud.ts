export type HostedSpeech = "xai" | "gemini" | "elevenlabs" | "deepgram";

export const SPEECH_PROVIDERS = ["off", "system", "kokoro", "xai", "gemini", "elevenlabs", "deepgram"] as const;
export type SpeechProvider = (typeof SPEECH_PROVIDERS)[number];

export const firstSpeech = (native: boolean): SpeechProvider => native ? "kokoro" : "system";

export const speechNames: Record<SpeechProvider, string> = {
  off: "Off", system: "This computer", kokoro: "Offline voices", xai: "xAI", gemini: "Gemini", elevenlabs: "ElevenLabs", deepgram: "Deepgram",
};

// A tracking URL can span several passages. Split its spoken form, then map the
// boundaries back to the written reply so Play still highlights one passage at a time.
function prepare(text: string) {
  const links: { after: number; skipped: number }[] = [];
  let skipped = 0;
  const spoken = text.replace(/<?\b(?:https?:\/\/|www\.)[^\s<>]+>?/gi, (url, offset: number) => {
    const suffix = /[.,?!:;]+$/.exec(url)?.[0] ?? "";
    const after = offset - skipped + "link".length;
    skipped += url.length - "link".length - suffix.length;
    links.push({ after, skipped });
    return "link" + suffix;
  });
  return { spoken, links };
}

export const speechText = (text: string) => prepare(text).spoken;

export function readingPassages(text: string) {
  const { spoken, links } = prepare(text);
  let link = 0;
  let skipped = 0;
  function written(offset: number) {
    while (link < links.length && links[link]!.after <= offset) skipped = links[link++]!.skipped;
    return offset + skipped;
  }
  return passagesOf(spoken).map(({ start, end }) => ({
    text: spoken.slice(start, end).trim(), start: written(start), end: written(end),
  }));
}

export interface Passage {
  readonly start: number;
  readonly end: number;
}

const PASSAGE_CHARS = 240;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function cutOf(start: number, text: string): number {
  const limit = start + PASSAGE_CHARS;
  const space = text.lastIndexOf(" ", limit);
  if (space > start) return space;
  const { index = limit, segment = "" } = graphemes.segment(text).containing(limit) ?? {};
  return index > start ? index : index + segment.length;
}

function splitLong({ start, end }: Passage, text: string): readonly Passage[] {
  if (end - start <= PASSAGE_CHARS) return [{ start, end }];
  const middle = cutOf(start, text);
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
