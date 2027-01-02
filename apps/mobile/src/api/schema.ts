import { z } from 'zod';
import { sourceOf } from '../rooms/source';

const EFFORTS = ['low', 'medium', 'high', 'extra_high', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];


const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((value) => value ?? undefined);
const isEffort = (text: unknown): text is Effort => EFFORTS.some((effort) => effort === text);
const KnownEffort = z.unknown().transform((text) => (isEffort(text) ? text : undefined));
const Choice = z.object({ provider: z.string(), model: optional(z.string()), effort: KnownEffort.optional() });
export const Selection = Choice;
export type Selection = z.infer<typeof Choice>;
const Block = z.object({ type: z.string(), text: z.string().optional(), name: z.string().optional() });

const Answer = z.object({ questionId: z.string(), optionIds: z.array(z.string()), custom: z.string().optional() });
export type Answer = z.infer<typeof Answer>;
const Answered = z.object({ state: z.literal('answered'), answers: z.array(Answer) });
const Dismissed = z.object({ state: z.literal('dismissed') });
export type Settlement = z.infer<typeof Answered> | z.infer<typeof Dismissed>;
const callOfCard = { callId: z.string() };
const SettledCard = z.discriminatedUnion('state', [Answered.extend(callOfCard), Dismissed.extend(callOfCard)]);

const stamp = { seq: z.number().int(), at: z.string() };
const turn = { ...stamp, turnId: z.string() };
const call = { ...turn, callId: z.string() };

const KnownEvent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session_created'), ...stamp, title: z.string() }),
  z.object({ kind: z.literal('chat_pending'), ...turn, text: z.string(), notice: z.string().optional() }),
  z.object({ kind: z.literal('chat_cancel'), ...turn }),
  z.object({ kind: z.literal('turn_started'), ...turn, text: z.string(), selection: optional(Choice), card: SettledCard.optional().catch(undefined), from: z.unknown().transform(sourceOf).optional() }),
  z.object({ kind: z.literal('review_started'), ...turn }),
  z.object({ kind: z.literal('limit_reached'), ...turn, limit: z.object({ kind: z.enum(['bot', 'routine']) }), model: z.string() }),
  z.object({ kind: z.literal('assistant_message'), ...turn, content: z.array(Block), model: z.string() }),
  z.object({ kind: z.literal('tool_call'), ...call, sessionId: z.string().optional(), tool: z.string(), input: z.unknown(), access: z.enum(['safe', 'needs_approval', 'rejected']), policyReason: z.string().optional() }),
  z.object({ kind: z.literal('waiting_approval'), ...call, reason: z.string() }),
  z.object({ kind: z.literal('approval_decided'), ...call, decision: z.enum(['approve', 'deny']) }),
  z.object({ kind: z.literal('tool_started'), ...call }),
  z.object({ kind: z.literal('tool_result'), ...call, status: z.enum(['ok', 'error', 'denied', 'interrupted', 'cancelled']), output: z.string() }),
  z.object({ kind: z.literal('call_task'), ...turn }),
  z.object({ kind: z.literal('call_result'), ...turn, status: z.enum(['completed', 'failed', 'cancelled']), reason: z.string(), text: z.string() }),
  z.object({ kind: z.literal('turn_ended'), ...turn, status: z.enum(['completed', 'failed', 'cancelled']), reason: z.string() }),
]);
const OtherEvent = z.object({ kind: z.string(), ...stamp }).transform(({ seq, at }) => ({ kind: 'other' as const, seq, at }));

/** A newer daemon can send kinds this app does not know. They still move the cursor. */
export const AgentEvent = z.union([KnownEvent, OtherEvent]);
export type AgentEvent = z.infer<typeof AgentEvent>;

export const Health = z.object({ status: z.literal('ok'), version: z.string().optional() });
export type Health = z.infer<typeof Health>;

export const Session = z.object({
  id: z.string(),
  title: z.string(),
  origin: z.object({ kind: z.string() }),
  status: z.enum(['idle', 'running', 'waiting_approval']),
  lastSeq: z.number().int(),
});
export type Session = z.infer<typeof Session>;
export const Sessions = z.object({ sessions: z.array(Session) });

const CliModel = z.object({ id: z.string(), name: z.string(), efforts: z.array(z.string()).transform((all) => all.filter(isEffort)), defaultEffort: KnownEffort.optional() });
const CliProvider = z.object({ provider: z.string(), name: z.string(), path: z.string().nullable(), signedIn: z.boolean().nullable(), models: z.array(CliModel) });
const ApiProvider = z.object({ ...Choice.shape, name: z.string().optional(), key: z.object({ configured: z.boolean() }).nullable(), problem: z.string().nullable() });
const ProviderAccount = z.object({ provider: z.string(), id: z.string(), label: z.string(), isDefault: z.boolean(), isNew: z.boolean() });
export const Overview = z.object({ configured: Choice, api: z.array(ApiProvider).default([]), cli: z.array(CliProvider).default([]), agents: z.array(CliProvider).default([]), connected: z.array(z.string()).optional(), accounts: z.array(ProviderAccount).optional().catch(undefined) });
export type Overview = z.infer<typeof Overview>;

const Schedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cron'), expression: z.string(), timezone: z.string().optional() }),
  z.object({ kind: z.literal('interval'), everySeconds: z.number() }),
]);
export type Schedule = z.infer<typeof Schedule>;
/** The phone shows a routine that starts on events, but only the desktop app can change those events. */
const SavedSchedule = z.union([Schedule, z.object({ kind: z.literal('event'), source: z.object({ kind: z.string() }) })]);
export type SavedSchedule = z.infer<typeof SavedSchedule>;

export const Routine = z.object({
  botId: z.string().optional(),
  updatedAt: z.string().optional(),
  id: z.string(),
  title: z.string(),
  prompt: z.string(),
  schedule: SavedSchedule,
  paused: z.boolean(),
  changeAlerts: z.boolean().optional(),
  comparisonValue: z.string().nullish(),
  nextRunAt: z.string().nullable(),
});
export type Routine = z.infer<typeof Routine>;
export const Routines = z.object({ routines: z.array(Routine) });

export const Run = z.object({
  id: z.string(),
  sessionId: z.string(),
  trigger: z.enum(['schedule', 'manual', 'event']),
  startedAt: z.string(),
  outcome: z.enum(['running', 'waiting_approval', 'completed', 'stopped', 'failed']),
  reason: z.string(),
});
export type Run = z.infer<typeof Run>;
export const Runs = z.object({ runs: z.array(Run) });

export const Memory = z.object({
  id: z.number(), text: z.string(), createdAt: z.string(), category: z.string().optional(), subject: optional(z.string()),
  // An older daemon sends none of these.
  scope: z.string().nullable().optional(), applies: z.string().optional(), kind: z.string().optional(), endsOn: z.string().optional(), disagreesWith: z.number().optional(),
});
export type Memory = z.infer<typeof Memory>;
export const Memories = z.object({ memories: z.array(Memory) });
export const MemorySource = z.object({
  memoryId: z.number(), savedBy: z.string().nullable(), createdAt: z.string(), kind: z.string().optional(), saidAt: z.string().optional(), place: z.string().optional(),
  typed: z.boolean().optional(), from: z.string().optional(),
  open: z.union([z.object({ kind: z.literal('chat'), botId: z.string(), itemId: z.string() }), z.object({ kind: z.literal('room'), roomId: z.string() })]).optional(),
});
export type MemorySource = z.infer<typeof MemorySource>;
export const MemoryTrace = z.object({ sources: z.array(MemorySource) });

export const SkillSummary = z.object({ slug: z.string(), name: z.string(), description: z.string(), provider: z.string().optional() });
export type SkillSummary = z.infer<typeof SkillSummary>;
export const SkillList = z.object({ skills: z.array(SkillSummary), broken: z.array(z.object({ folder: z.string(), problem: z.string() })).default([]) });
export type SkillList = z.infer<typeof SkillList>;
export const Skill = SkillSummary.extend({ instructions: z.string(), files: z.array(z.string()).default([]) });
export type Skill = z.infer<typeof Skill>;
export type SkillText = Pick<Skill, 'name' | 'description' | 'instructions'>;
export type RoutineDraft = Pick<Routine, 'title' | 'prompt' | 'botId' | 'changeAlerts'> & { schedule: Schedule; paused?: boolean };

export const LibraryFile = z.object({ path: z.string(), type: z.string(), size: z.number(), modifiedAt: z.string() });
export type LibraryFile = z.infer<typeof LibraryFile>;
export const Library = z.object({ files: z.array(LibraryFile), truncated: z.boolean() });
export type Library = z.infer<typeof Library>;
export const LibraryPreview = z.object({
  file: LibraryFile,
  preview: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), text: z.string(), truncated: z.boolean() }),
    z.object({ kind: z.literal('image'), data: z.string() }),
    z.object({ kind: z.literal('none'), reason: z.enum(['too_large', 'not_supported']) }),
  ]),
});
export type LibraryPreview = z.infer<typeof LibraryPreview>;

export const EventsPage = z.object({ events: z.array(AgentEvent) });
