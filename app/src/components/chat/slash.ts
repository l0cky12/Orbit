import { withSkill } from "../../core/skills/pick";

export interface Slash {
  readonly text: string;
  readonly start: number;
  readonly query: string;
  readonly after: string;
}

export function slashAt(text: string, caret: number, last: Slash | null): Slash | null {
  const typed = /(?:^|\s)\/([^\s/]*)$/.exec(text.slice(0, caret))?.[1];
  if (typed === undefined) return null;
  const start = caret - typed.length - 1;
  const rest = text.slice(caret);
  const isSame = last?.start === start && rest.endsWith(last.after);
  const after = isSame ? last.after : typed ? rest.replace(/^[^\s/]+/, "") : rest;
  return { text, start, query: text.slice(start + 1, text.length - after.length), after };
}

export const withPicked = ({ text, start, after }: Slash, slug: string) =>
  withSkill(text.slice(0, start) + after.replace(/^ /, ""), slug);
