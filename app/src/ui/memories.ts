import { createSampleMemories } from "../core/memories/sample";
import { createMemories } from "../core/memories/store";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";

export const memories = createMemories(isNative ? shell : createSampleMemories(), troubleOf);

export const useMemories = () => useStore(memories, (state) => state);
