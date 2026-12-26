export interface GmailDraft {
  readonly service: "gmail";
  readonly account: string;
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
  readonly subject: string;
  readonly body: string;
  readonly threadId: string;
}

export interface SlackDraft {
  readonly service: "slack";
  readonly target: string;
  readonly threadTs: string;
  readonly body: string;
}

export type Draft = GmailDraft | SlackDraft;
export type Changes = Partial<Omit<GmailDraft & Omit<SlackDraft, "service">, "service">>;

export interface DraftCard {
  readonly id: string;
  readonly draft: Draft;
  readonly state: "pending" | "sending" | "sent" | "discarded" | "failed";
  readonly revision: number;
  readonly error: string | null;
  readonly unconfirmed: boolean;
  readonly sentAt: string | null;
}

export const isOpen = ({ state }: DraftCard) => state === "pending" || state === "failed";

const MADE = /^\{"draftCard":"([\da-f-]{36})"/;

export function draftCardIn({ status, output }: { readonly status: string; readonly output: string }): { draftCardId?: string } {
  const id = status === "ok" ? MADE.exec(output)?.[1] : undefined;
  return id === undefined ? {} : { draftCardId: id };
}
