import { z } from 'zod';
import { Question } from '../question-card/card';

const Status = z.enum(['idle', 'running', 'waiting_approval']).catch('idle');

const Agent = z.object({ id: z.string(), name: z.string(), sessionId: z.string() });
export type Agent = z.infer<typeof Agent>;
export const Agents = z.object({ agents: z.array(Agent) });

const Message = z.object({
  seq: z.number().int(),
  id: z.string(),
  kind: z.enum(['user', 'agent', 'note']).catch('note'),
  authorId: z.string().nullable(),
  authorName: z.string(),
  text: z.string(),
  at: z.string(),
});
export type RoomMessage = z.infer<typeof Message>;

const Member = z.object({ id: z.string(), name: z.string(), sessionId: z.string(), status: Status, asks: z.boolean().optional() });
export type Member = z.infer<typeof Member>;

export const Approval = z.object({ sessionId: z.string(), callId: z.string(), tool: z.string(), input: z.unknown(), reason: z.string() });
export type Approval = z.infer<typeof Approval>;

const source = { sessionId: z.string(), callId: z.string() };
const WaitingCard = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('question'), ...source, questions: z.array(Question).min(1) }),
  z.object({ kind: z.literal('draft'), ...source, draftId: z.string().min(1) }),
]);
export type WaitingCard = z.infer<typeof WaitingCard>;
/** Leaves out a card that this version cannot draw, so the rest of the room still opens. */
const WaitingCards = z.array(WaitingCard.nullable().catch(null)).default([]).transform((cards) => cards.filter((card) => card !== null));

export const Subagent = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['running', 'completed', 'failed', 'stopped']).catch('stopped'),
  sessionId: z.string(),
  result: z.string().default(''),
  createdAt: z.string(),
  finishedAt: z.string().nullable().default(null),
  activity: z.string().default(''),
  approvals: z.array(Approval).default([]),
  cards: WaitingCards,
});
export type Subagent = z.infer<typeof Subagent>;
export const Subagents = z.object({ subagents: z.array(Subagent) });
export const StoppedSubagent = z.object({ subagent: Subagent });

export type ReplyChoice = { replyMode: 'auto' | 'everyone' } | { replyMode: 'speaker'; speaker: string };
const summary = {
  id: z.string(), title: z.string(), createdAt: z.string(), members: z.array(Member), lastMessage: Message.nullable(),
  routing: z.boolean().optional(), replyMode: z.enum(['auto', 'everyone', 'speaker']).optional().catch(undefined), speakerId: z.string().nullish(),
};
const RoomSummary = z.object(summary);
export type RoomSummary = z.infer<typeof RoomSummary>;
export const Rooms = z.object({ rooms: z.array(RoomSummary) });

const RoomView = z.object({
  ...summary,
  messages: z.array(Message),
  approvals: z.array(Approval.extend({ agentId: z.string() })).default([]),
  cards: WaitingCards,
  subagents: z.array(Subagent).default([]),
});
export type RoomView = z.infer<typeof RoomView>;
export const RoomReply = z.object({ room: RoomView });
export const Posted = z.object({ result: z.string() });
