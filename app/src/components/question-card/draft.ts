import type { Answer, Question } from "../../core/question-card";
import { createStore, useStore } from "../../lib/store";

type Pick = Omit<Answer, "questionId">;

export interface Draft {
  readonly step: number;
  readonly picks: ReadonlyMap<string, Pick>;
}

const NOTHING: Pick = { optionIds: [] };
const NEW: Draft = { step: 0, picks: new Map() };

/** Outside the component, because switching to another Bot unmounts the card. */
const drafts = createStore<Record<string, Draft>>({});
export const useDraft = (key: string) => useStore(drafts, (all) => all[key]) ?? NEW;
export const saveDraft = (key: string, draft: Draft) => drafts.set({ [key]: draft });

export const pickOf = ({ picks }: Draft, { id }: Question): Pick => picks.get(id) ?? NOTHING;
export const isAnswered = ({ optionIds, custom = "" }: Pick) => optionIds.length > 0 || custom.trim() !== "";

const withPick = (draft: Draft, { id }: Question, pick: Pick): Draft => ({ ...draft, picks: new Map([...draft.picks, [id, pick]]) });

export function withOption(draft: Draft, question: Question, optionId: string): Draft {
  if (question.select !== "multiple") return withPick(draft, question, { optionIds: [optionId] });
  const pick = pickOf(draft, question);
  const isPicked = pick.optionIds.includes(optionId);
  return withPick(draft, question, { ...pick, optionIds: isPicked ? pick.optionIds.filter((id) => id !== optionId) : [...pick.optionIds, optionId] });
}

export function withCustom(draft: Draft, question: Question, custom: string): Draft {
  const { optionIds } = pickOf(draft, question);
  return withPick(draft, question, { optionIds: question.select === "multiple" || !custom.trim() ? optionIds : [], custom });
}

export const answersIn = (draft: Draft, questions: readonly Question[]): readonly Answer[] =>
  questions.map((question) => {
    const { optionIds, custom = "" } = pickOf(draft, question);
    return { questionId: question.id, optionIds, ...(custom.trim() && { custom: custom.trim() }) };
  });
