import { z } from 'zod';
import type { AgentEvent } from '../../events.js';

export const ASK_QUESTION = 'ask_question';

const Id = z.string().regex(/^[\w-]{1,64}$/, 'must be 1 to 64 letters, digits, _ or -');
const Label = z.string().trim().min(1).max(200);

const Option = z.strictObject({
  id: Id.describe('Unique within the question'),
  label: Label.describe('What the user reads on the button'),
  style: z.enum(['default', 'primary', 'danger']).default('default').describe('primary: the choice you recommend. danger: a choice that destroys something.'),
});

const Question = z.strictObject({
  id: Id.describe('Unique within the card'),
  prompt: z.string().trim().min(1).max(500).describe('One question, in plain words'),
  options: z.array(Option).min(1).max(9),
  select: z.enum(['single', 'multiple']).default('single').describe('multiple: the user can pick more than one option'),
  allowCustom: z.boolean().default(false).describe('Adds an "Other" field for an answer in the user\'s own words'),
});
export type Question = z.infer<typeof Question>;

const repeated = (values: string[]) => values.find((value, index) => values.indexOf(value) !== index);

export const AskQuestion = z
  .strictObject({
    questions: z.array(Question).min(1).max(8).describe('With more than one, the user answers them in order and submits them together'),
  })
  .superRefine(({ questions }, context) => {
    const refuse = (path: (string | number)[], message: string) => context.addIssue({ code: 'custom', path: ['questions', ...path], message });
    const question = repeated(questions.map(({ id }) => id));
    if (question !== undefined) refuse([], `two questions have the id ${question}`);
    for (const [index, { options }] of questions.entries()) {
      const id = repeated(options.map((option) => option.id));
      if (id !== undefined) refuse([index, 'options'], `two options have the id ${id}`);
      const label = repeated(options.map((option) => option.label));
      if (label !== undefined) refuse([index, 'options'], `two options have the label ${label}`);
    }
  });

const Answer = z.strictObject({ questionId: z.string(), optionIds: z.array(z.string()).max(9).default([]), custom: z.string().trim().min(1).max(2_000).optional() });
export type Answer = z.infer<typeof Answer>;

export const Settlement = z.discriminatedUnion('state', [z.strictObject({ state: z.literal('answered'), answers: z.array(Answer).max(8) }), z.strictObject({ state: z.literal('dismissed') })]);
export type Settlement = z.infer<typeof Settlement>;

export type SettledCard = Settlement & { callId: string };

export type QuestionCard = { callId: string; turnId: string; questions: Question[] } & ({ state: 'pending' } | Settlement);

export class InvalidAnswer extends Error {}

function checkedAnswer({ id, prompt, options, select, allowCustom }: Question, given: Answer[]): Answer {
  const answers = given.filter(({ questionId }) => questionId === id);
  const [answer] = answers;
  if (!answer || answers.length > 1) throw new InvalidAnswer(`answer the question "${prompt}" once`);
  const { optionIds, custom } = answer;
  const unknown = optionIds.find((optionId) => !options.some((option) => option.id === optionId));
  if (unknown !== undefined) throw new InvalidAnswer(`the question "${prompt}" has no option ${unknown}`);
  if (repeated(optionIds) !== undefined) throw new InvalidAnswer(`the question "${prompt}" has an option that is picked twice`);
  if (custom !== undefined && !allowCustom) throw new InvalidAnswer(`the question "${prompt}" takes only its options`);
  const picks = optionIds.length + (custom === undefined ? 0 : 1);
  if (picks === 0) throw new InvalidAnswer(`the question "${prompt}" has no answer`);
  if (select === 'single' && picks > 1) throw new InvalidAnswer(`the question "${prompt}" takes one answer`);
  return { questionId: id, optionIds: options.flatMap((option) => (optionIds.includes(option.id) ? [option.id] : [])), ...(custom !== undefined && { custom }) };
}

export function checkedSettlement(questions: Question[], given: Settlement): Settlement {
  if (given.state === 'dismissed') return given;
  const stray = given.answers.find(({ questionId }) => !questions.some(({ id }) => id === questionId));
  if (stray) throw new InvalidAnswer(`this card has no question ${stray.questionId}`);
  return { state: 'answered', answers: questions.map((question) => checkedAnswer(question, given.answers)) };
}

const quoted = (text: string) => JSON.stringify(text);

/**
 * The message that starts the Bot's next turn. It repeats the questions, because a summary can replace the card before the Bot reads the answer.
 * It quotes them as the Bot's own words, because the model follows what the user says and only the picks are the user's.
 */
export function messageOf(questions: Question[], settlement: Settlement): string {
  const asked = ({ prompt }: Question) => `You asked: ${quoted(prompt)}`;
  if (settlement.state === 'dismissed') return `I dismissed your card without an answer.\n${questions.map(asked).join('\n')}`;
  return questions
    .map((question) => {
      const answer = settlement.answers.find(({ questionId }) => questionId === question.id);
      const picked = question.options.flatMap(({ id, label }) => (answer?.optionIds.includes(id) ? [quoted(label)] : []));
      return [asked(question), ...(picked.length > 0 ? [`I picked: ${picked.join(', ')}`] : []), ...(answer?.custom === undefined ? [] : [`I wrote: ${answer.custom}`])].join('\n');
    })
    .join('\n\n');
}

export const asksQuestion = (tool: string, status: string): boolean => tool === ASK_QUESTION && status === 'ok';

export function cardEntries(events: AgentEvent[]): { card: QuestionCard; opened: { seq: number; at: string } }[] {
  const asked = new Map<string, QuestionCard>();
  const cards = new Map<string, { card: QuestionCard; opened: { seq: number; at: string } }>();
  for (const event of events) {
    if (event.kind === 'tool_call' && event.tool === ASK_QUESTION) {
      const parsed = AskQuestion.safeParse(event.input);
      if (parsed.success) asked.set(event.callId, { callId: event.callId, turnId: event.turnId, questions: parsed.data.questions, state: 'pending' });
    }
    if (event.kind === 'tool_result' && event.status === 'ok') {
      const card = asked.get(event.callId);
      if (card) cards.set(event.callId, { card, opened: { seq: event.seq, at: event.at } });
    }
    if (event.kind === 'turn_started' && event.card) {
      const { callId, ...settlement } = event.card;
      const entry = cards.get(callId);
      if (entry) entry.card = { ...entry.card, ...settlement };
    }
  }
  return [...cards.values()];
}

export const cardsIn = (events: AgentEvent[]): QuestionCard[] => cardEntries(events).map(({ card }) => card);
