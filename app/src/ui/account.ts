import { useEffect } from "react";
import { wordsOf } from "../core/introduction";
import type { Memory } from "../core/memories/types";
import { account as sampleAccount } from "../core/sample";
import { createStore, useStore } from "../lib/store";
import { useIsReachable } from "../native/desktop";
import { interview } from "./interview";
import { introduction } from "./introduction";
import { memories, memoryService } from "./memories";
import { showsSample } from "./params";
import { mode } from "./session";

const UNNAMED = "This computer";
const inMemory = mode.kind !== "home" && !showsSample;
const account = createStore({ name: mode.kind === "home" ? mode.account.email : showsSample ? sampleAccount.name : UNNAMED });

/** Setup and the interview save the name of the user as this fact, and the user can delete it in Memory. */
const isName = ({ category, subject, scope }: Memory) => category === "user_profile" && subject === "Name" && scope === null;

let asked = 0;
async function readName() {
  const mine = ++asked;
  try {
    const names = (await memoryService.listMemories("Name")).filter(isName);
    const newest = names.toSorted((one, other) => other.updatedAt.localeCompare(one.updatedAt) || other.id - one.id)[0];
    if (mine === asked) account.set({ name: wordsOf(newest?.text) || UNNAMED });
  } catch {
    // agentd did not answer, so the name on the screen stays until the next read.
  }
}

/** The email address in Skydocked Home, and otherwise the name that the user gave. */
export function useAccountName() {
  const reachable = useIsReachable();
  const unsaved = useStore(introduction, ({ name, given }) => (given ? wordsOf(name) : ""));
  const answering = useStore(interview, ({ saving }) => saving);
  const found = useStore(memories, (state) => state.found);
  useEffect(() => {
    if (!inMemory) return;
    if (unsaved) account.set({ name: unsaved });
    else if (reachable && !answering) void readName();
  }, [reachable, unsaved, answering, found]);
  return useStore(account, ({ name }) => name);
}
