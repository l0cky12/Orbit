import { createStore, useStore } from "../lib/store";

/** Set only through the inspection handle, to match reference captures that lack what Orbit adds. */
interface Capture {
  /** Hides the note about the simulation and the add and edit buttons. */
  readonly quiet: boolean;
  /** Hides the Bot's language in the Activity pane. The Language setting stays. */
  readonly hideLanguage: boolean;
}

export const capture = createStore<Capture>({ quiet: false, hideLanguage: false });

export const useCapture = <S>(select: (value: Capture) => S): S => useStore(capture, select);
