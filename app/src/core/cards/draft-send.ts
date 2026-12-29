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
  readonly workspace?: string;
  readonly target: string;
  readonly threadTs: string;
  readonly body: string;
}

export type Draft = GmailDraft | SlackDraft;
export type GmailAction = { revision: number } & (
  | { action: "schedule"; dueAt: string }
  | { action: "cancel" | "check" }
  | { action: "review" | "send"; draft: GmailDraft }
);
export interface FollowUp {
  email: string;
  threadId: string;
  status: "available" | "scheduled" | "unknown" | "ready" | "ambiguous" | "answered" | "superseded" | "draft" | "reviewed" | "sending" | "sent" | "uncertain" | "refused";
  revision: number;
  dueAt: string | null;
  body: string;
}
export type Changes = Partial<Omit<GmailDraft & Omit<SlackDraft, "service">, "service">>;

export type DraftWorkspace = { readonly id: string; readonly name: string; readonly host: string };

export interface DraftCard {
  readonly id: string;
  readonly draft: Draft;
  readonly state: "pending" | "sending" | "sent" | "discarded" | "failed";
  readonly revision: number;
  readonly error: string | null;
  readonly unconfirmed: boolean;
  readonly sentAt: string | null;
  readonly followUp?: FollowUp;
  readonly slackWorkspaces?: readonly DraftWorkspace[];
  readonly slackDelivery?: {
    readonly workspace: DraftWorkspace;
    readonly channel: { readonly id: string; readonly name: string };
    readonly messageTs: string | null;
    readonly url: string;
  };
}

export const isOpen = ({ state }: DraftCard) => state === "pending" || state === "failed";

const MADE = /^\{"draftCard":"([\da-f-]{36})"/;

export function draftCardIn({ status, output }: { readonly status: string; readonly output: string }): { draftCardId?: string } {
  const id = status === "ok" ? MADE.exec(output)?.[1] : undefined;
  return id === undefined ? {} : { draftCardId: id };
}
