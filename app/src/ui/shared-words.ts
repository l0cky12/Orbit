import { createSampleWords, createSharedWords, type SharedWordService } from "../core/voice/shared-words";
import { list, text } from "../lib/parse";
import { openDocument } from "../lib/storage";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { showsSample } from "./params";

const SAMPLE = ["agentd", "Skydocked"];

const browserWords = () => createSampleWords([], openDocument<readonly string[]>({
  storage: () => localStorage, key: "dictionary", version: 1, parse: list(text), onTrouble() {},
}));

const service: SharedWordService = isNative ? shell : showsSample ? createSampleWords(SAMPLE) : browserWords();
export const sharedWords = createSharedWords(service, troubleOf);

export const useSharedWords = () => useStore(sharedWords, (state) => state);
