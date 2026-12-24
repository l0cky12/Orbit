import { createSampleMemories, sampleMemories } from "../core/memories/sample";
import { createMemories } from "../core/memories/store";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { showsSample } from "./params";

export const memories = createMemories(isNative ? shell : createSampleMemories(showsSample ? sampleMemories : []), troubleOf);

export const useMemories = () => useStore(memories, (state) => state);
