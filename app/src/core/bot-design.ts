import { ABOUT_LIMIT, BOT_NAME_LIMIT, INSTRUCTIONS_LIMIT } from "./types";

export interface BotDesign {
  name: string;
  about: string;
  instructions: string;
}

const LABEL = "orbit-bot";

/** Reads the bot proposed in a fenced `orbit-bot` block: its name, its description, then its instructions. */
export function botDesign(reply: string): BotDesign | undefined {
  const lines = reply.split(/\r?\n/).map((line) => line.trimEnd());
  const start = lines.findIndex((line) => /^`{3,}orbit-bot$/.test(line));
  if (start < 0) return;
  const end = closing(lines, start);
  if (end < 0) return;
  const [, name, about, instructions] = /^(.+)\n+(.+)\n+([^]+)$/.exec(lines.slice(start + 1, end).join("\n").trim()) ?? [];
  if (!name || !about || !instructions) return;
  const design = { name: name.trim(), about: about.trim(), instructions };
  if (design.name.length > BOT_NAME_LIMIT || design.about.length > ABOUT_LIMIT || instructions.length > INSTRUCTIONS_LIMIT) return;
  return design;
}

/** Instructions can hold a code block with a fence as long as the outer one. Ending there would silently cut them short. */
function closing(lines: readonly string[], start: number): number {
  const width = lines[start]!.length - LABEL.length;
  let inCode = false;
  for (let i = start + 1; i < lines.length; i++) {
    const [, fence, info] = /^(`{3,})([^`]*)$/.exec(lines[i]!) ?? [];
    if (!fence || fence.length < width) continue;
    if (info) inCode = true;
    else if (inCode) inCode = false;
    else return i;
  }
  return -1;
}
