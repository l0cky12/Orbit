interface Block {
  readonly type: string;
  readonly name?: string | undefined;
}

/** Bots write their answer beside these calls. Beside any other call, text only tells what comes next. */
const BESIDE_ANSWER = new Set(["memory_write", "remember", "memory_forget", "ask_question"]);

/** Tells that the text of this message is a progress note, which the chat leaves out. */
export const isNote = (content: readonly Block[]): boolean =>
  content.some(({ type, name }) => type === "tool_use" && !BESIDE_ANSWER.has(name ?? ""));
