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
export function renderIssue({ id, description, diagnostics }: Report): { title: string; body: string } {
  const fence = '`'.repeat(Math.max(3, longestRun(description, '`') + 1));
  const quoted = description.split('\n').map((line) => `| ${line}`);
  const labels = {
    version: 'Skydocked', node: 'Node.js', platform: 'Platform', arch: 'Architecture',
    daemon: 'Daemon', config: 'Configuration', sandbox: 'Bubblewrap available', errors: 'Recent errors',
  };
  const facts = Object.entries(diagnostics ?? {}).map(([name, value]) => `- ${labels[name as keyof typeof labels]}: ${value}`);
  const body = [
    'Reported through Skydocked without GitHub sign-in.',
    '',
    fence,
    ...quoted,
    fence,
    '',
    ...(facts.length ? ['## Diagnostics', '', ...facts, ''] : []),
    `Report id: \`${id}\``,
  ].join('\n');
  return { title: title(description), body };
}
