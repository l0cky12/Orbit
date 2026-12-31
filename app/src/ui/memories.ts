import { createSampleMemories, parseMemories, sampleMemories, sampleTrace } from "../core/memories/sample";
import { createMemories } from "../core/memories/store";
import type { Memory, MemoryService } from "../core/memories/types";
import { openDocument } from "../lib/storage";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { showsSample } from "./params";
import { core } from "./session";

const browserMemories = () => createSampleMemories([], openDocument<readonly Memory[]>({
  storage: () => localStorage, key: "memories", version: 1, parse: parseMemories, onTrouble() {},
}));

export const memoryService: MemoryService = isNative ? shell : showsSample ? createSampleMemories(sampleMemories, undefined, () => sampleTrace(core.snapshot().conversations)) : browserMemories();
export const memories = createMemories(memoryService, troubleOf);

export const useMemories = () => useStore(memories, (state) => state);
