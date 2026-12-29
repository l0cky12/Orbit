export type { Changes, Draft, DraftCard, DraftWorkspace, FollowUp, GmailAction, GmailDraft, SlackDraft } from "../../lib/draft-send/types";

const MADE = /^\{"draftCard":"([\da-f-]{36})"/;

export function draftCardIn({ status, output }: { readonly status: string; readonly output: string }): { draftCardId?: string } {
  const id = status === "ok" ? MADE.exec(output)?.[1] : undefined;
  return id === undefined ? {} : { draftCardId: id };
}
