/**
 * Makes test meetings from the AMI Meeting Corpus (https://groups.inf.ed.ac.uk/ami/corpus/), CC BY 4.0.
 * Nothing of the corpus is in this repository. The first run downloads the annotations, about 22 MB.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SOURCE = 'https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip';
export const work = join(homedir(), '.cache', 'skydocked-meeting-notes');
const corpus = join(work, 'ami');
const PEOPLE = ['A', 'B', 'C', 'D'];
const ROLES = { PM: 'project manager', ME: 'marketing expert', UI: 'user interface designer', ID: 'industrial designer' };
/** As the recorder does: a pause ends a line, and no line is longer than this. */
const PAUSE = 1;
const LONGEST = 24;

const read = (path) => (existsSync(join(corpus, path)) ? readFileSync(join(corpus, path), 'latin1') : '');
const decode = (text) => text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>');

function download() {
  if (existsSync(join(corpus, 'words'))) return;
  mkdirSync(corpus, { recursive: true });
  const zip = join(work, 'ami.zip');
  execFileSync('curl', ['-sSfL', '-o', zip, SOURCE]);
  execFileSync('unzip', ['-q', '-o', zip, '-d', corpus]);
}

/** What the people who annotated the corpus wrote down. */
function sentences(id, section) {
  const [found = ''] = new RegExp(`<${section}[ >][\\s\\S]*?</${section}>`).exec(read(`abstractive/${id}.abssumm.xml`)) ?? [];
  return Array.from(found.matchAll(/<sentence[^>]*>([\s\S]*?)<\/sentence>/g), ([, text]) => decode(text).trim()).filter((text) => text && !/^\W*NA\W*$/i.test(text));
}

const topicCount = (id) => [...read(`topics/${id}.topic.xml`).matchAll(/^ {3}<topic /gm)].length;
const seriesOf = (id) => id.replace(/[a-d]$/, '');

/** Fixed before any score: enough of all three kinds of annotation, one meeting per group of people, in the order of a hash. */
export function choose() {
  const ids = Array.from(read('corpusResources/meetings.xml').matchAll(/observation="([^"]*)"/g), ([, id]) => id);
  const hasAll = (id) => sentences(id, 'decisions').length >= 2 && sentences(id, 'actions').length >= 2 && topicCount(id) >= 3 && PEOPLE.every((person) => read(`words/${id}.${person}.words.xml`));
  const order = (id) => createHash('sha256').update(`skydocked meeting reports:${id}`).digest('hex');
  const complete = ids.filter(hasAll);
  const series = new Set();
  const chosen = complete.toSorted((a, b) => order(a).localeCompare(order(b))).filter((id) => !series.has(seriesOf(id)) && series.add(seriesOf(id))).slice(0, 10);
  return { total: ids.length, complete: complete.length, development: chosen.filter((_, at) => at % 2 === 0), unseen: chosen.filter((_, at) => at % 2 === 1) };
}

const wordsOf = (id, person) =>
  Array.from(read(`words/${id}.${person}.words.xml`).matchAll(/<w nite:id="[^"]*words(\d+)" starttime="([\d.]+)" endtime="([\d.]+)"([^>]*)>([^<]*)<\/w>/g), ([, at, start, end, rest, text]) => ({
    person, at: Number(at), start: Number(start), end: Number(end), isPunctuation: rest.includes('punc="true"'), text: decode(text),
  }));

function linesOf(words, speaker) {
  const lines = [];
  for (const word of words.toSorted((a, b) => a.start - b.start || a.at - b.at)) {
    const line = lines.at(-1);
    if (line && word.start - line.end <= PAUSE && (word.isPunctuation || word.end - line.start <= LONGEST)) {
      line.text += (word.isPunctuation ? '' : ' ') + word.text;
      line.end = Math.max(line.end, word.end);
    } else if (!word.isPunctuation) lines.push({ speaker, start: word.start, end: word.end, text: word.text });
  }
  return lines;
}

const TOPIC_NAMES = () => new Map(Array.from(read('ontologies/default-topics.xml').matchAll(/nite:id="(top[.\d]*)" name="([^"]*)"/g), ([, id, name]) => [id, name]));

/** The minutes that the annotators gave each topic. A topic that comes back counts once. */
function topicsOf(id, words) {
  const at = new Map(PEOPLE.map((person) => [person, new Map(words.filter((word) => word.person === person).map((word) => [word.at, word]))]));
  const names = TOPIC_NAMES();
  const topics = new Map();
  for (const [block, attributes] of read(`topics/${id}.topic.xml`).matchAll(/^ {3}<topic ([^>]*)>[\s\S]*?^ {3}<\/topic>/gm)) {
    const kind = names.get(/default-topics\.xml#id\(([^)]*)\)/.exec(block)?.[1]);
    const name = decode(/(?:other_)?description="([^"]*)"/.exec(attributes)?.[1] ?? kind ?? 'other');
    const times = Array.from(block.matchAll(/\.([A-D])\.words\.xml#id\([^)]*?words(\d+)\)(?:\.\.id\([^)]*?words(\d+)\))?/g)).flatMap(([, person, from, to = from]) => {
      const found = [];
      for (let word = Number(from); word <= Number(to); word++) found.push(at.get(person).get(word));
      return found.filter(Boolean);
    });
    if (!times.length) continue;
    const span = [Math.min(...times.map(({ start }) => start)), Math.max(...times.map(({ end }) => end))];
    topics.set(name, [...(topics.get(name) ?? []), span]);
  }
  return Array.from(topics, ([name, spans]) => ({ name, spans, minutes: spans.reduce((sum, [from, to]) => sum + to - from, 0) / 60 }));
}

export function load(id) {
  const words = PEOPLE.flatMap((person) => wordsOf(id, person));
  const [, people = ''] = new RegExp(`observation="${id}"[^>]*>([\\s\\S]*?)</meeting>`).exec(read('corpusResources/meetings.xml')) ?? [];
  const roles = Object.fromEntries(Array.from(people.matchAll(/nxt_agent="([A-D])"[^>]*role="([^"]*)"/g), ([, person, role]) => [person, ROLES[role] ?? role]));
  // Person A sits at this computer. The recorder cannot tell the other three apart.
  const captions = [...linesOf(words.filter(({ person }) => person === 'A'), 'You'), ...linesOf(words.filter(({ person }) => person !== 'A'), 'Others')]
    .toSorted((a, b) => a.start - b.start).map((line, index) => ({ id: index + 1, ...line }));
  return {
    id, bot: 'Pip', startedAt: '2027-01-05T15:00:00.000Z', captions,
    key: { you: roles.A ?? null, roles, decisions: sentences(id, 'decisions'), actions: sentences(id, 'actions'), open: sentences(id, 'problems'), topics: topicsOf(id, words) },
  };
}

if (import.meta.main) {
  download();
  const chosen = choose();
  writeFileSync(new URL('ami.json', import.meta.url), `${JSON.stringify(chosen, null, 2)}\n`);
  for (const id of [...chosen.development, ...chosen.unseen]) {
    const { captions, key } = load(id);
    console.log(id, chosen.unseen.includes(id) ? 'unseen' : 'development', `${Math.round(captions.at(-1).end / 60)} min`, `${captions.length} lines`, `${captions.reduce((sum, { text }) => sum + text.length, 0)} characters`,
      `${key.decisions.length} decisions`, `${key.actions.length} actions`, `${key.topics.length} topics`, `you=${key.you}`);
  }
}
