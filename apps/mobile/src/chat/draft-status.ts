import type { Saving } from '../state/connection';
import { PHONE } from '../lib/phone';

/** What the line under a message box says about whether the words in it are on the phone for good. Null says nothing. */
export function draftStatus(saving: Saving, hasText: boolean): string | null {
  if (saving === 'failed') return `Not saved yet. Unlock this ${PHONE}, or copy your text before you close the app.`;
  if (!hasText) return null;
  return saving === 'saving' ? 'Saving draft…' : `Draft kept on this ${PHONE}. It goes to Skydocked only when you tap Send.`;
}

/** What a message that did not arrive says about where its words are. */
export function unsentStatus(saving: Saving): string {
  return saving === 'failed'
    ? `Could not keep this on the ${PHONE}. Copy it before you close the app.`
    : `Kept on this ${PHONE}. It is sent only when you tap Send again.`;
}
