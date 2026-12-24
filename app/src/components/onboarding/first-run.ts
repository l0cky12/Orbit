import { flag } from "../../lib/parse";
import { openDocument, type DocumentStorage } from "../../lib/storage";

export interface FirstRun {
  /** Marks the wizard as begun when it has to be shown, so that a window closed halfway shows it again. */
  begin(): boolean;
  complete(): void;
}

export function createFirstRun({ storage, hasSavedData }: { storage: () => DocumentStorage; hasSavedData: boolean }): FirstRun {
  const completed = openDocument({ storage, key: "onboarding_completed", version: 1, parse: flag, onTrouble() {} });
  return {
    begin() {
      const known = completed.read();
      if (known ?? hasSavedData) return false;
      if (known === null) completed.write(false);
      return true;
    },
    complete: () => void completed.write(true),
  };
}
