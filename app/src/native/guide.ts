import { object, text } from "../lib/parse";
import { openDocument, type DocumentStorage } from "../lib/storage";

export interface Change {
  sha: string;
  title: string;
  steps: string[];
  expected: string;
  prompt: string;
  internal: boolean;
}

export interface Guide {
  revision: string;
  changes: Change[];
}

interface History { current: string; previous: string }

export function installedGuide(build: Guide, storage: () => DocumentStorage) {
  const saved = openDocument<History>({
    storage, key: "update_history", version: 1, parse: object({ current: text, previous: text }, {}), onTrouble: () => {},
  });
  const history = saved.read();
  const fresh = build.revision !== history?.current;
  const previous = (fresh ? history?.current : history?.previous) ?? "";
  const end = build.changes.findIndex(({ sha }) => sha === previous);
  const changes = build.changes.slice(0, end === -1 ? 12 : end).filter((change) => !change.internal);
  return {
    changes, complete: end !== -1, fresh,
    remember: () => build.revision && fresh && saved.write({ current: build.revision, previous }),
  };
}
