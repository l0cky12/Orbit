import { createStore, useStore } from "../lib/store";

interface Capture {
  readonly quiet: boolean;
  readonly hideLanguage: boolean;
}

export const capture = createStore<Capture>({ quiet: false, hideLanguage: false });

export const useCapture = <S>(select: (value: Capture) => S): S => useStore(capture, select);
