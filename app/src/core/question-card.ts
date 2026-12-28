import { flag, list, object, oneOf, text } from "../lib/parse";
import type { QuestionItem } from "./types";

interface QuestionOption {
  readonly id: string;
  readonly label: string;
  readonly style?: "default" | "primary" | "danger";
}

export interface Question {
  readonly id: string;
  readonly prompt: string;
  readonly options: readonly QuestionOption[];
  readonly select?: "single" | "multiple";
  readonly allowCustom?: boolean;
}

export interface Answer {
  readonly questionId: string;
  readonly optionIds: readonly string[];
  readonly custom?: string;
}

export type Settlement = { readonly state: "answered"; readonly answers: readonly Answer[] } | { readonly state: "dismissed" };

export interface QuestionCard {
  readonly callId: string;
  readonly questions: readonly Question[];
  readonly settlement: Settlement | null;
}

const asked = object<{ questions: readonly Question[] }>({
  questions: list(object<Question>(
    { id: text, prompt: text, options: list(object<QuestionOption>({ id: text, label: text }, { style: oneOf(["default", "primary", "danger"]) })) },
    { select: oneOf(["single", "multiple"]), allowCustom: flag },
  )),
}, {});

export function questionsIn(input: unknown): readonly Question[] {
  try {
    return asked(input).questions;
  } catch {
    return [];
  }
}

export const answerTo = ({ settlement }: QuestionCard, { id }: Question): Answer | undefined =>
  settlement?.state === "answered" ? settlement.answers.find(({ questionId }) => questionId === id) : undefined;

const STATES = { answered: "answered", dismissed: "skipped" } as const;

/** One plain question for each step, which is what an export holds and what an older Skydocked can import. */
export const plainQuestions = (card: QuestionCard): readonly QuestionItem[] =>
  card.questions.map((question, i) => {
    const answer = answerTo(card, question);
    return {
      id: `${card.callId}:q${i + 1}`, kind: "question", title: question.prompt, options: question.options.map(({ label }) => label),
      state: card.settlement ? STATES[card.settlement.state] : "open",
      ...(question.select === "multiple" && { multi: true }),
      ...(question.allowCustom && { other: true }),
      ...(answer && { answer: question.options.flatMap(({ id }, at) => (answer.optionIds.includes(id) ? [at] : [])) }),
      ...(answer?.custom && { otherText: answer.custom }),
    };
  });

export function cardItem(card: QuestionCard): QuestionItem | null {
  const [first] = plainQuestions(card);
  return first ? { ...first, card } : null;
}
