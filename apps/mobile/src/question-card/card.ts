import { z } from 'zod';
import type { AgentEvent, Settlement } from '../api/schema';
import type { Item } from '../backup/items';
import type { Entry } from '../state/transcript';

const Option = z.object({ id: z.string(), label: z.string(), style: z.enum(['default', 'primary', 'danger']).catch('default') });
const Question = z.object({
  id: z.string(),
  prompt: z.string(),
  options: z.array(Option).min(1),
  select: z.enum(['single', 'multiple']).default('single'),
  allowCustom: z.boolean().default(false),
});
export type Question = z.infer<typeof Question>;
const Asked = z.object({ questions: z.array(Question).min(1) });

export type QuestionCard = { callId: string; questions: readonly Question[]; settlement: Settlement | null };
export type QuestionEntry = { kind: 'question'; id: string; text: string; card: QuestionCard };

/** The card that a call asks for, or null for any other event. */
export function cardIn(event: AgentEvent): QuestionCard | null {
  if (event.kind !== 'tool_call' || event.tool !== 'ask_question' || event.access === 'rejected') return null;
  const { data } = Asked.safeParse(event.input);
  return data ? { callId: event.callId, questions: data.questions, settlement: null } : null;
}

/** Runs after the event has changed `entries`. The card takes the place of its own call and of the message that carries the answer. */
export function placeQuestionCard(entries: Entry[], event: AgentEvent): void {
  const placeOf = (callId: string) => entries.map((entry) => entry.kind === 'question' && entry.card.callId === callId).lastIndexOf(true);
  const card = cardIn(event);
  if (card && event.kind === 'tool_call') {
    if (event.access === 'safe') entries.pop();
    entries.push({ kind: 'question', id: `${card.callId}:card`, text: card.questions.map(({ prompt }) => prompt).join('\n'), card });
  }
  if (event.kind === 'tool_result' && event.status !== 'ok') {
    const at = placeOf(event.callId);
    if (at >= 0) entries.splice(at, 1);
  }
  if (event.kind === 'turn_started' && event.card) {
    const { callId, ...settlement } = event.card;
    const at = placeOf(callId);
    const entry = entries[at];
    if (entry?.kind !== 'question') return;
    entries.pop();
    entries[at] = { ...entry, card: { ...entry.card, settlement } };
  }
}

export const answerTo = ({ settlement }: QuestionCard, { id }: Question) =>
  settlement?.state === 'answered' ? settlement.answers.find(({ questionId }) => questionId === id) : undefined;

const STATES = { answered: 'answered', dismissed: 'skipped' } as const;

/** The cards that the user saw, each as one plain question for each step. Copies `plainQuestions` in app/src/core/question-card.ts for a backup. */
export function plainQuestionsIn(events: readonly AgentEvent[]): ReadonlyMap<string, readonly Item[]> {
  const cards = new Map<string, QuestionCard>();
  for (const event of events) {
    const card = cardIn(event);
    if (card) cards.set(card.callId, card);
    if (event.kind === 'tool_result' && event.status !== 'ok') cards.delete(event.callId);
    if (event.kind === 'turn_started' && event.card) {
      const { callId, ...settlement } = event.card;
      const settled = cards.get(callId);
      if (settled) cards.set(callId, { ...settled, settlement });
    }
  }
  return new Map([...cards].map(([callId, card]) => [callId, plainQuestions(card)]));
}

const plainQuestions = (card: QuestionCard): Item[] =>
  card.questions.map((question, index) => {
    const answer = answerTo(card, question);
    return {
      id: `${card.callId}:q${index + 1}`,
      kind: 'question',
      title: question.prompt,
      options: question.options.map(({ label }) => label),
      state: card.settlement ? STATES[card.settlement.state] : 'open',
      ...(question.select === 'multiple' && { multi: true }),
      ...(question.allowCustom && { other: true }),
      ...(answer && { answer: question.options.flatMap(({ id }, at) => (answer.optionIds.includes(id) ? [at] : [])) }),
      ...(answer?.custom && { otherText: answer.custom }),
    };
  });
