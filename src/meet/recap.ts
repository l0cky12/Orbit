import { untilAborted } from '../abort.js';
import type { Provider } from '../provider.js';
import type { MeetingNotes } from './notes.js';

const SUMMARY_MS = 3 * 60_000;

export type Result = { notes: string; notice: string; summary: boolean };
type Options = {
  name: string;
  model: (() => Provider) | null;
  /** Ends a summary early. If it already ended, Skydocked is stopping. */
  cancel: AbortSignal;
  checkpoint: (notes: string, captions: string) => void;
};

/** Saves the words first, so they survive a model that fails or takes too long. */
export async function recap(words: MeetingNotes, notice: string, { name, model, cancel, checkpoint }: Options): Promise<Result> {
  const notes = words.excerpts();
  checkpoint(notes, words.transcript());
  if (cancel.aborted) return { notes, summary: false, notice: 'Skydocked stopped during the meeting. Only partial notes are available.' };
  if (!model) return { notes, summary: false, notice };
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(SUMMARY_MS)]);
  try {
    return { notes: await untilAborted(signal, words.ask(model(), { name, question: null }, signal)), summary: true, notice };
  } catch {
    const failed = !cancel.aborted && 'The model could not finish a summary. Skydocked saved caption excerpts.';
    return { notes, summary: false, notice: [notice, failed].filter(Boolean).join(' ') };
  }
}
