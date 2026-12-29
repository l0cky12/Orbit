import { z } from 'zod';
import { VaultForm } from '../cards/vault-form/form';
import { PageCall } from '../pages/calls';

/** The items of a desktop conversation, which is what a Skydocked export holds. Keep them the same as `item` in app/src/core/saved.ts. */
const id = z.string();
const text = z.string();
const flag = z.boolean().optional();
const at = z.number().optional();
const from = z.enum(['bot', 'user']);

const Step = z.object({ label: text, detail: text.optional(), active: flag, done: flag });
const TimeItem = z.object({ id, kind: z.literal('time'), label: text, at });
const TextItem = z.object({ id, kind: z.literal('text'), from, md: text, reaction: text.optional(), replyTo: text.optional(), author: text.optional(), turnId: text.optional(), replyable: flag, startedId: text.optional() });
const QuestionItem = z.object({
  id,
  kind: z.literal('question'),
  title: text,
  options: z.array(text),
  state: z.enum(['open', 'answered', 'skipped']),
  subtitle: text.optional(),
  multi: flag,
  other: flag,
  answer: z.array(z.number()).optional(),
  otherText: text.optional(),
});
const ToolItem = z.object({ id, kind: z.literal('tool'), title: text, app: text, state: z.enum(['running', 'done']), steps: z.array(Step), took: text.optional(), expanded: flag, at, pageCall: PageCall.optional() });
const ApprovalItem = z.object({
  id,
  kind: z.literal('approval'),
  app: text,
  icon: text,
  title: text,
  rule: text,
  state: z.enum(['open', 'processing', 'allowed', 'denied', 'stopped']),
  body: text.optional(),
  detail: text.optional(),
  vaultForm: VaultForm.optional(),
  always: flag,
  expanded: flag,
  at,
  pageCall: PageCall.optional(),
});

export const Item = z
  .discriminatedUnion('kind', [
    TimeItem,
    z.object({ id, kind: z.literal('note'), label: text }),
    z.object({ id, kind: z.literal('event'), icon: text, lead: text, detail: text.optional() }),
    TextItem,
    QuestionItem,
    ToolItem,
    ApprovalItem,
    z.object({
      id,
      kind: z.literal('draft'),
      app: text,
      icon: text,
      title: text,
      body: text,
      action: text,
      state: z.enum(['open', 'editing', 'sent', 'discarded']),
      lead: text.optional(),
      leadValue: text.optional(),
    }),
    z.object({ id, kind: z.literal('files'), from, items: z.array(z.object({ name: text, type: text, size: text.optional(), tone: text.optional() })) }),
    z.object({ id, kind: z.literal('images'), from, items: z.array(z.object({ name: text, scene: text, pending: flag })) }),
  ])
  .refine((item) => item.kind !== 'question' || !item.answer?.some((index) => item.options[index] === undefined), { path: ['answer'], message: 'a list of options' });
export type Item = z.infer<typeof Item>;
export type ItemOf<K extends Item['kind']> = Extract<Item, { kind: K }>;

export const Conversation = z.object({ bot: z.object({ id, name: text }), items: z.array(Item) });
export type Conversation = z.infer<typeof Conversation>;
