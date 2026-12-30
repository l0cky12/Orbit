import { pathToFileURL } from 'node:url';

export async function writePages(address, token, { requestMs = 5_000, turnMs = 30_000, pollMs = 100 } = {}) {
  const ask = async (path, body, deadline) => {
    const timeout = AbortSignal.timeout(requestMs);
    const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout;
    const answer = await fetch(`http://${address}/v1/${path}`, {
      signal, headers: { authorization: `Bearer ${token}` }, ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
    if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
    return answer.json();
  };
  const { id: session } = await ask('sessions', { title: 'Q4 review' });

  async function send(tool, input) {
    const deadline = AbortSignal.timeout(turnMs);
    let status = 'sending';
    try {
      await ask(`sessions/${session}/messages`, { text: `call ${tool} ${JSON.stringify(input)}` }, deadline);
      do {
        deadline.throwIfAborted();
        ({ status } = await ask(`sessions/${session}`, undefined, deadline));
        if (status === 'waiting_approval') throw new Error('unexpected approval request');
        if (status !== 'idle') await new Promise(resolve => setTimeout(resolve, pollMs));
      } while (status !== 'idle');
      const { pages } = await ask('pages', undefined, deadline);
      if (!pages[0]) throw new Error('no Page was saved');
      return pages[0];
    } catch (error) {
      throw new Error(`${tool} in session ${session} (last status: ${status}): ${error.message}`, { cause: error });
    }
  }

  const { id } = await send('write_page', { title: 'Q4 business review', content });
  const { version } = await send('edit_page', { id, replacements: [{ find: '410000,455000', replace: '410000,482000' }] });
  if (version !== 2) throw new Error(`edit_page in session ${session} (last status: idle): the Page is at version ${version}, not 2`);
}

const block = (kind, json) => `\`\`\`${kind}\n${JSON.stringify(json)}\n\`\`\``;
const content = [
  'Revenue grew in both regions.',
  block('kpi', { items: [{ label: 'Revenue', value: 783000, unit: '$', change: 15.5, changeLabel: 'vs Q3', trend: [530, 587, 678, 783] }, { label: 'Churn', value: 2.1, unit: '%', change: -0.4, changeLabel: 'vs Q3', better: 'down', trend: [3, 2.8, 2.5, 2.1] }] }),
  block('chart', { type: 'bar', title: 'Revenue by quarter', unit: '$', labels: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Americas', values: [320000, 355000, 410000, 455000] }, { name: 'Europe', values: [210000, 232000, 268000, 301000] }] }),
  '| Region | Q3 | Q4 |\n|---|--:|--:|\n| Americas | $410K | $482K |\n| Europe | $268K | $301K |',
  '```mermaid\ngraph LR\n  A[Draft] --> B{Approved?}\n  B -->|yes| C[Publish]\n  B -->|no| A\n```',
].join('\n\n');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await writePages(process.argv[2], process.argv[3]);
