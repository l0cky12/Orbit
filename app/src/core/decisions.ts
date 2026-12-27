type Source = { readonly sessionId: string; readonly callId: string };

export type Decision = {
  readonly bot: { readonly id: string | null; readonly name: string };
  readonly openedAt: string;
  readonly reason: string;
  readonly revision: number;
} & (
  | { readonly kind: "approval" | "question"; readonly source: Source }
  | { readonly kind: "draft"; readonly source: Source & { readonly draftId: string } }
);
