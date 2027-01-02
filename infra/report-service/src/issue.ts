import { describeDetails } from '../../../app/src/core/bug-report';
import type { Report } from './report';

const longestRun = (text: string, char: string): number => Math.max(0, ...(text.match(new RegExp(`${char}+`, 'g')) ?? []).map((run) => run.length));

function title(description: string): string {
  const summary = (description.split('\n').find((line) => line.trim()) ?? '')
    .replace(/[^\p{L}\p{M}\p{N} .,'_-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `Bug report: ${Array.from(summary).slice(0, 60).join('').trimEnd() || 'no summary'}`;
}

/**
 * The text of a report is untrusted. It goes into a code block, which GitHub does not render or link.
 * A `| ` starts each line, so that no line begins with a slash command that a bot might run.
 */
function quote(text: string): string[] {
  const fence = '`'.repeat(Math.max(3, longestRun(text, '`') + 1));
  return [fence, ...text.split('\n').map((line) => `| ${line}`), fence, ''];
}

/** This line is how a retry finds the issue again. The words of a user cannot make one, because `| ` starts each of their lines. */
const idLine = (id: string): string => `Report id: \`${id}\``;
export const hasReportId = (body: string, id: string): boolean => body.split(/\r?\n/).includes(idLine(id));

/** `privateLink` opens the log and the email, which GitHub never gets, because this service cannot delete an issue. */
export function renderIssue({ id, description, steps, email, log, diagnostics }: Report, privateLink?: string): { title: string; body: string } {
  const kept = [log && 'the log', email && 'an email address for a reply'].filter(Boolean).join(' and ');
  const body = [
    'Sent from Skydocked.',
    '',
    ...quote(description),
    ...(steps ? ['## Steps', '', ...quote(steps)] : []),
    ...(diagnostics ? ['## Facts', '', ...describeDetails(diagnostics).map((line) => `- ${line}`), ''] : []),
    ...(privateLink ? [`[Open ${kept}](${privateLink}). It is deleted 90 days after the report.`, ''] : []),
    idLine(id),
  ].join('\n');
  return { title: title(description), body };
}
