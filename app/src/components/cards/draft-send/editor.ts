import type { DraftCard } from "../../../core/cards/draft-send";
import { editorCache, type Recovery } from "../../../lib/draft-send/editor";
import { list, number, object, record, text } from "../../../lib/parse";
import { movedKey } from "../../../lib/storage";
import { createStore } from "../../../lib/store";
import { shell, troubleOf, type Shell } from "../../../native/bridge";
export { conflictWarning, draftOnScreen, reviewedSlack, type DraftEditor, type Shown } from "../../../lib/draft-send/editor";

type DraftClient = Pick<Shell, "draftCard" | "saveDraftCard" | "reviewDraftCard" | "sendDraftCard" | "discardDraftCard" | "followUpDraftCard">;

const parse = object<Omit<Recovery, "conflicts"> & { conflicts: readonly string[] }>({
  revision: number, base: record(text), writing: record(text), unsaved: record(text), conflicts: list(text),
}, {});

// The page can disappear before the next queued PATCH starts. Keep only the dirty fields, keyed by
// the card UUID, and remove only our own copy after acknowledgement (another window may have edited).
function recoveryFor(id: string) {
  const key = movedKey(() => localStorage, `orbit.draft-card.${id}`, `skydocked.draft-card.${id}`);
  let owned: string | null = null;
  return {
    read(card: DraftCard): Recovery | null {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const saved = parse(JSON.parse(raw));
        const valid = (field: string): field is keyof Recovery["unsaved"] =>
          field !== "service" && (Object.hasOwn(card.draft, field) || (field === "workspace" && card.draft.service === "slack"));
        if (!Object.keys(saved.unsaved).every(valid) || !saved.conflicts.every(valid)) return null;
        owned = raw;
        return { ...saved, conflicts: saved.conflicts };
      } catch {
        return null;
      }
    },
    write(copy: Recovery | null) {
      try {
        if (copy) {
          const raw = JSON.stringify(copy);
          localStorage.setItem(key, raw);
          owned = raw;
        } else if (owned && localStorage.getItem(key) === owned) {
          localStorage.removeItem(key);
          owned = null;
        }
      } catch {
        // Storage can be unavailable. The editor still keeps its copy and drains the save queue.
      }
    },
  };
}

const options = (id: string) => ({
  delay: 100,
  createStore,
  problem: troubleOf,
  outdated: (error: unknown) => typeof error === "object" && error !== null && "kind" in error && error.kind === "busy",
  requireSentCheck: true,
  recovery: recoveryFor(id),
});

export const createDraftEditors = (client: DraftClient) => editorCache(client, options);
const editors = createDraftEditors(shell);
export const sharedEditor = editors.get;
// Include edits still in flight for cards the user navigated away from.
globalThis.addEventListener?.("pagehide", editors.leave);
