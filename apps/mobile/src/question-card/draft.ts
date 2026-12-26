import type { Answer } from '../api/schema';
import { createStore } from '../state/store';
import type { Question } from './card';

type Pick = Omit<Answer, 'questionId'>;
export type Draft = { step: number; picks: ReadonlyMap<string, Pick> };

const NOTHING: Pick = { optionIds: [] };
export const NEW_DRAFT: Draft = { step: 0, picks: new Map() };

/** Outside the component, because the list unmounts a card that is scrolled away. */
export const drafts = createStore<Readonly<Record<string, Draft>>>({});

export const pickOf = ({ picks }: Draft, { id }: Question): Pick => picks.get(id) ?? NOTHING;
export const isAnswered = ({ optionIds, custom = '' }: Pick): boolean => optionIds.length > 0 || custom.trim() !== '';

const withPick = (draft: Draft, { id }: Question, pick: Pick): Draft => ({ ...draft, picks: new Map([...draft.picks, [id, pick]]) });

export function withOption(draft: Draft, question: Question, optionId: string): Draft {
  if (question.select === 'single') return withPick(draft, question, { optionIds: [optionId] });
  const pick = pickOf(draft, question);
  const isPicked = pick.optionIds.includes(optionId);
  return withPick(draft, question, { ...pick, optionIds: isPicked ? pick.optionIds.filter((id) => id !== optionId) : [...pick.optionIds, optionId] });
}

export function withCustom(draft: Draft, question: Question, custom: string): Draft {
  const { optionIds } = pickOf(draft, question);
  return withPick(draft, question, { optionIds: question.select === 'multiple' || !custom.trim() ? optionIds : [], custom });
}

export const answersIn = (draft: Draft, questions: readonly Question[]): Answer[] =>
  questions.map((question) => {
    const { optionIds, custom = '' } = pickOf(draft, question);
    return { questionId: question.id, optionIds, ...(custom.trim() && { custom: custom.trim() }) };
  });
