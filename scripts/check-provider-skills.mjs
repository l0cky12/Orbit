// Compares the skill folders on the disk with what a Bot gets, without any code of the app.
// It starts a real agentd on a throwaway home with copies of the folders, and talks to it over HTTP.
//   npm run build && node scripts/check-provider-skills.mjs [home with .claude/skills, .codex/skills and so on]
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const FOLDERS = [
  ['Claude Code', ['.claude/skills']],
  ['Codex', ['.codex/skills', '.agents/skills']],
  ['Grok', ['.grok/skills', '.agents/skills', '.claude/skills']],
  ['OpenCode', ['.config/opencode/skills', '.agents/skills', '.claude/skills']],
];
const source = process.argv[2];
const home = mkdtempSync(join(tmpdir(), 'check-provider-skills-'));
const agentd = join(home, '.agentd');
const problems = [];
const check = (what, holds) => {
  console.log(`${holds ? 'ok  ' : 'FAIL'} ${what}`);
  if (!holds) problems.push(what);
};

function install(folder, slug, text, head = `name: ${slug}\ndescription: Use for ${slug}`) {
  mkdirSync(join(home, folder, slug), { recursive: true });
  writeFileSync(join(home, folder, slug, 'SKILL.md'), `---\n${head}\n---\n\n${text}\n`);
}

/** One value of the frontmatter: plain, quoted, or a block after > or |, with its lines joined. */
function field(text, key) {
  const lines = (/^---\r?\n([^]*?)\r?\n---/.exec(text)?.[1] ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^\S/.test(line));
  const first = lines[start].slice(key.length + 1).trim().replace(/^[>|][+-]?$/, '');
  const value = [first, ...rest.slice(0, end < 0 ? undefined : end)].join(' ').replace(/\s+/g, ' ').trim();
  if (/^".*"$/.test(value)) return JSON.parse(value);
  return /^'.*'$/.test(value) ? value.slice(1, -1).replaceAll("''", "'") : value;
}

/** What a person would expect from the folders: the first provider with a slug wins, and a skill for the user alone is left out. */
function onDisk() {
  const skills = new Map();
  for (const [provider, folders] of FOLDERS) {
    for (const folder of folders.map((name) => join(home, name)).filter(existsSync)) {
      for (const slug of readdirSync(folder)) {
        const file = join(folder, slug, 'SKILL.md');
        if (skills.has(slug) || !existsSync(file) || !statSync(file).isFile()) continue;
        const text = readFileSync(file, 'utf8');
        if (field(text, 'disable-model-invocation') === 'true') continue;
        skills.set(slug, { provider, name: field(text, 'name') ?? slug, text, folder: join(folder, slug) });
      }
    }
  }
  return skills;
}

let api;
async function start() {
  const child = spawn(process.execPath, [resolve(import.meta.dirname, '../dist/main.js')], {
    cwd: home, stdio: ['ignore', 'ignore', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, AGENTD_HOME: agentd, LANG: 'C.UTF-8', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS },
  });
  const closed = new Promise(done => child.once('close', done));
  let stopping;
  const stop = () => stopping ??= (async () => {
    const force = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try {
      child.kill('SIGTERM');
      await closed;
    } finally {
      clearTimeout(force);
    }
  })();
  let failure;
  child.once('error', error => { failure = error; });
  try {
    let log = '';
    child.stderr.on('data', (chunk) => (log += chunk));
    const deadline = Date.now() + 60_000;
    while (!log.includes('"daemon started"')) {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > deadline) throw new Error(`agentd did not start: ${log}`);
      await sleep(20);
    }
    const { url } = JSON.parse(readFileSync(join(agentd, 'endpoint.json'), 'utf8'));
    const authorization = `Bearer ${readFileSync(join(agentd, 'token'), 'utf8').trim()}`;
    api = async (method, path, body) => {
      const answer = await fetch(url + path, { method, headers: { authorization, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      const json = await answer.json();
      return answer.ok ? json : { status: answer.status, ...json };
    };
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}

/** A new chat with the fake model, which runs the tool calls that the message names. */
async function asBot(...calls) {
  const { id } = await api('POST', '/v1/sessions', {});
  await api('POST', `/v1/sessions/${id}/messages`, { text: calls.map(([tool, input]) => `call ${tool} ${JSON.stringify(input)}`).join('\n') });
  while ((await api('GET', `/v1/sessions/${id}`)).status === 'running') await sleep(20);
  return (await api('GET', `/v1/sessions/${id}/events`)).events.filter(({ kind }) => kind === 'tool_result').map(({ output }) => output);
}

async function compare(when) {
  const expected = onDisk();
  const { broken } = await api('GET', '/v1/pulled-skills');
  for (const [slug, { folder }] of expected) if (broken.some((skill) => skill.folder === folder)) expected.delete(slug);
  const [list] = await asBot(['skill_list', {}]);
  const listed = new Map([...list.matchAll(/^- (\S+) \((.*), from (Claude Code|Codex|Grok|OpenCode)\): /gm)].map(([, slug, name, provider]) => [slug, `${name} from ${provider}`]));
  const slugs = [...expected.keys()].sort();
  check(`${when}: a Bot lists the same ${slugs.length} skills as the disk (${broken.length} broken)`, slugs.join() === [...listed.keys()].sort().join());
  check(`${when}: each has the name and the provider from the disk`, slugs.every((slug) => listed.get(slug) === `${expected.get(slug).name} from ${expected.get(slug).provider}`));
  const texts = [];
  for (let from = 0; from < slugs.length; from += 10) texts.push(...await asBot(...slugs.slice(from, from + 10).map((slug) => ['skill_load', { slug }])));
  const different = slugs.filter((slug, index) => !texts[index]?.trimEnd().endsWith(expected.get(slug).text.trimEnd()));
  check(`${when}: skill_load gives the text on the disk for each${different.length ? `, but not for ${different.join(', ')}` : ''}`, slugs.length > 0 && different.length === 0);
  return listed;
}

let stop;
try {
  mkdirSync(agentd, { mode: 0o700 });
  writeFileSync(join(agentd, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, outputLimitBytes: 1_000_000 }));
  for (const folder of new Set(FOLDERS.flatMap(([, folders]) => folders))) {
    if (source && existsSync(join(source, folder))) cpSync(join(source, folder), join(home, folder), { recursive: true, dereference: true });
  }
  install('.claude/skills', 'check-claude', 'From Claude Code.');
  install('.codex/skills', 'check-codex', 'From Codex.');
  install('.grok/skills', 'check-grok', 'From Grok.');
  install('.config/opencode/skills', 'check-opencode', 'From OpenCode.');
  install('.claude/skills', 'check-both', 'The copy of Claude Code.');
  install('.codex/skills', 'check-both', 'The copy of Codex.');
  install('.claude/skills', 'check-mine', 'Only for the user.', 'name: Mine\ndescription: Not for a model\ndisable-model-invocation: true');
  install('.claude/skills', 'check-broken', 'Longer than agentd reads. '.repeat(6_000));

  stop = await start();
  const first = await compare('at the start');
  check('a skill that only Grok has needs no approval', first.has('check-grok'));
  check('a skill with disable-model-invocation is left out', !first.has('check-mine'));
  check('a skill that agentd reports as broken is left out', (await api('GET', '/v1/pulled-skills')).broken.length > 0 && !first.has('check-broken'));

  appendFileSync(join(home, '.claude/skills/check-claude/SKILL.md'), '\nA new line.\n');
  rmSync(join(home, '.codex/skills/check-codex'), { recursive: true });
  install('.codex/skills', 'check-new', 'Installed later.');
  await api('POST', '/v1/pulled-skills/refresh', {});
  const second = await compare('after an edit, a removal and an installation');
  check('the edited skill is live, the removed one is gone and the new one is there', (await asBot(['skill_load', { slug: 'check-claude' }]))[0].includes('A new line.') && !second.has('check-codex') && second.has('check-new'));

  const { skills } = await api('GET', '/v1/pulled-skills');
  const refused = await api('POST', `/v1/pulled-skills/${skills.find(({ slug }) => slug === 'check-claude').id}/decision`, { decision: 'reject' });
  check(`a rejection is refused with a reason: ${refused.status} ${refused.error}`, refused.status === 409 && /Settings/.test(refused.error));
  await stop();
  stop = await start();
  await compare('after a restart');
} finally {
  try {
    await stop?.();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
console.log(problems.length ? `${problems.length} checks failed` : 'everything matches');
process.exitCode = problems.length ? 1 : 0;
