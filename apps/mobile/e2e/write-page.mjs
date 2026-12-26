const [address, token] = process.argv.slice(2);

const ask = async (path, body) => {
  const answer = await fetch(`http://${address}/v1/${path}`, { headers: { authorization: `Bearer ${token}` }, ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
  return answer.json();
};
const { id: session } = await ask('sessions', { title: 'Q4 review' });

async function send(tool, input) {
  await ask(`sessions/${session}/messages`, { text: `call ${tool} ${JSON.stringify(input)}` });
  for (;;) {
    const { status } = await ask(`sessions/${session}`);
    if (status === 'idle') break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const { pages } = await ask('pages');
  return pages[0];
}

const block = (kind, json) => `\`\`\`${kind}\n${JSON.stringify(json)}\n\`\`\``;
const content = [
  'Revenue grew in both regions.',
  block('kpi', { items: [{ label: 'Revenue', value: 783000, unit: '$', change: 15.5, changeLabel: 'vs Q3', trend: [530, 587, 678, 783] }, { label: 'Churn', value: 2.1, unit: '%', change: -0.4, changeLabel: 'vs Q3', better: 'down', trend: [3, 2.8, 2.5, 2.1] }] }),
  block('chart', { type: 'bar', title: 'Revenue by quarter', unit: '$', labels: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Americas', values: [320000, 355000, 410000, 455000] }, { name: 'Europe', values: [210000, 232000, 268000, 301000] }] }),
  '| Region | Q3 | Q4 |\n|---|--:|--:|\n| Americas | $410K | $482K |\n| Europe | $268K | $301K |',
  '```mermaid\ngraph LR\n  A[Draft] --> B{Approved?}\n  B -->|yes| C[Publish]\n  B -->|no| A\n```',
].join('\n\n');

const { id } = await send('write_page', { title: 'Q4 business review', content });
const { version } = await send('edit_page', { id, replacements: [{ find: '410000,455000', replace: '410000,482000' }] });
if (version !== 2) throw new Error(`the Page is at version ${version}, not 2`);
