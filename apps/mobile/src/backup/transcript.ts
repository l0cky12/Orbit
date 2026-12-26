import type { Item, ItemOf } from './items';

export type Line = { text: string; isDone?: boolean; output?: string };
export type Part = { kind: 'markdown' | 'text' | 'quote' | 'code' | 'status'; text: string } | { kind: 'list'; lines: Line[] };
export type Entry = { kind: 'aside'; text: string } | { kind: 'entry'; from: 'bot' | 'user'; heading: string; parts: Part[] };

const QUESTION_OUTCOMES = { open: 'Not answered yet', answered: 'Answered', skipped: 'Skipped' };
const DRAFT_OUTCOMES = { open: 'Not sent', editing: 'Not sent', sent: 'Sent', discarded: 'Discarded' };
const APPROVAL_OUTCOMES = { open: 'Waiting for an answer', processing: 'Being processed', allowed: 'Allowed', denied: 'Denied', stopped: 'Stopped' };

function approvalStatus({ state, rule }: ItemOf<'approval'>): string {
  return state === 'open' || state === 'processing' ? APPROVAL_OUTCOMES[state] : `${APPROVAL_OUTCOMES[state]} · ${rule}`;
}

export function entryFor(bot: string) {
  let dates: Intl.DateTimeFormat | undefined;
  const timeLabel = ({ at, label }: ItemOf<'time'>) => {
    if (at === undefined) return label;
    const date = new Date(at);
    // Imported timestamps can fall outside the Date range. Intl.format would throw.
    if (Number.isNaN(date.getTime())) return `${date.toString()}, ${label}`;
    dates ??= new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return `${dates.format(date)}, ${label}`;
  };
  return (item: Item) => entryOf(item, bot, timeLabel);
}

const part = (kind: Exclude<Part['kind'], 'list'>, text: string | undefined): Part[] => (text ? [{ kind, text }] : []);
const list = (lines: Line[]): Part[] => (lines.length ? [{ kind: 'list', lines }] : []);

function stepLine({ label, detail, done }: ItemOf<'tool'>['steps'][number]): Line {
  const isDone = done === true;
  if (label.includes('\n')) return { text: detail ?? 'Output', isDone, output: label };
  return { text: detail ? `${label}: ${detail}` : label, isDone };
}

/** What the HTML export and the read-only copy both show for one item. */
function entryOf(item: Item, bot: string, timeLabel: (item: ItemOf<'time'>) => string): Entry {
  const byBot = (heading: string, parts: Part[]): Entry => ({ kind: 'entry', from: 'bot', heading: `${bot} ${heading}`, parts });
  switch (item.kind) {
    case 'time':
      return { kind: 'aside', text: timeLabel(item) };
    case 'note':
      return { kind: 'aside', text: item.label };
    case 'event':
      return { kind: 'aside', text: item.detail ? `${item.lead}: ${item.detail}` : item.lead };
    case 'text':
      return {
        kind: 'entry',
        from: item.from,
        heading: item.from === 'user' ? 'You' : item.author ? 'Another Bot' : bot,
        parts: [...part('quote', item.replyTo), ...part('markdown', item.md), ...part('status', item.reaction && `Reaction: ${item.reaction}`)],
      };
    case 'question':
      return byBot(`asked: ${item.title}`, [
        ...part('text', item.subtitle),
        ...list(item.options.map((text, index) => ({ text, isDone: item.answer?.includes(index) ?? false }))),
        ...part('text', item.otherText && `Something else: ${item.otherText}`),
        ...part('status', QUESTION_OUTCOMES[item.state]),
      ]);
    case 'tool':
      return byBot(`used a tool: ${item.title} (${item.state === 'running' ? 'running' : (item.took ?? 'done')})`, list(item.steps.map(stepLine)));
    case 'approval':
      return byBot(`asked for approval: ${item.title} (${item.app})`, [...part('text', item.body), ...part('code', item.detail), ...part('status', approvalStatus(item))]);
    case 'draft':
      return byBot(`wrote a draft: ${item.title} (${item.app})`, [
        ...part('text', item.lead && `${item.lead}: ${item.leadValue ?? ''}`),
        ...part('code', item.body),
        ...part('status', DRAFT_OUTCOMES[item.state]),
      ]);
    case 'files':
    case 'images': {
      const lines =
        item.kind === 'files'
          ? item.items.map(({ name, type, size }) => ({ text: `${name} (${size ? `${type}, ${size}` : type})` }))
          : item.items.map(({ name, pending }) => ({ text: pending ? `${name} (not ready yet)` : name }));
      return { kind: 'entry', from: item.from, heading: `${item.from === 'user' ? 'You' : bot} shared ${item.kind}`, parts: list(lines) };
    }
  }
}
