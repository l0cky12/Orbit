import { ABOUT_LIMIT, BOT_NAME_LIMIT, INSTRUCTIONS_LIMIT } from "./types";

export interface BotDesign {
  name: string;
  about: string;
  instructions: string;
}

const FENCE = /^`{4,}(?:skydocked|orbit)-bot$/;
export const mayHoldBotDesign = (reply: string) => /`{4}(?:skydocked|orbit)-bot/.test(reply);

/**
 * Reads the bot proposed in a fenced `skydocked-bot` block: its name, its description, then its instructions.
 * The fence needs four backticks. With three, a code block in the instructions would end them early and drop the limits after it.
 */
export function botDesign(reply: string): BotDesign | undefined {
  const lines = reply.split(/\r?\n/).map((line) => line.trimEnd());
  const start = lines.findIndex((line) => FENCE.test(line));
  if (start < 0) return;
  const width = lines[start]!.lastIndexOf("`") + 1;
  const end = lines.findIndex((line, i) => i > start && line.length >= width && /^`+$/.test(line));
  if (end < 0) return;
  const [, name, about, instructions] = /^(.+)\n+(.+)\n+([^]+)$/.exec(lines.slice(start + 1, end).join("\n").trim()) ?? [];
  if (!name || !about || !instructions) return;
  const design = { name: name.trim(), about: about.trim(), instructions };
  if (design.name.length > BOT_NAME_LIMIT || design.about.length > ABOUT_LIMIT || instructions.length > INSTRUCTIONS_LIMIT) return;
  return design;
}
