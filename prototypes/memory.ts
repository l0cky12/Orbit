import Database from 'better-sqlite3';
import { machine } from './stats.js';

type Case = { fact: string; keyword: string; paraphrase: string };

const cases: Case[] = [
  { fact: 'The staging database runs on port 5433.', keyword: 'Which port does the staging database use?', paraphrase: 'How do I connect to the pre-production Postgres?' },
  { fact: 'Weekly reports go out every Friday at 4pm.', keyword: 'When do weekly reports go out?', paraphrase: 'What is the deadline for the end-of-week summary?' },
  { fact: 'The user prefers tabs over spaces in Go files.', keyword: 'Does the user prefer tabs or spaces in Go?', paraphrase: 'How should I indent this golang source?' },
  { fact: 'The office wifi network is named Heron.', keyword: 'What is the office wifi network called?', paraphrase: 'Which SSID do I join at work?' },
  { fact: 'Backups are stored in the cedar bucket.', keyword: 'Where are backups stored?', paraphrase: 'If we lose the data, where do I restore it from?' },
  { fact: 'The user is allergic to peanuts.', keyword: 'What is the user allergic to?', paraphrase: 'Any dietary restrictions for the dinner booking?' },
  { fact: 'Deploys are frozen from December 20 to January 3.', keyword: 'When are deploys frozen?', paraphrase: 'Can I ship this over the holidays?' },
  { fact: 'The on-call rotation changes on Tuesdays.', keyword: 'Which day does the on-call rotation change?', paraphrase: 'When does pager duty hand over?' },
  { fact: 'Invoices need approval from the finance lead above 500 dollars.', keyword: 'Which invoices need finance approval?', paraphrase: 'Who signs off on a large bill?' },
  { fact: 'The mobile app supports Android 12 and newer.', keyword: 'Which Android versions does the mobile app support?', paraphrase: 'Will it run on an old phone?' },
  { fact: 'The user wants replies in British English.', keyword: 'Which English should replies use?', paraphrase: 'Is it color or colour?' },
  { fact: 'The build cache lives in /var/cache/forge.', keyword: 'Where does the build cache live?', paraphrase: 'What can I delete to free up compile artifacts?' },
  { fact: 'The customer demo laptop is a ThinkPad in locker 7.', keyword: 'Where is the customer demo laptop?', paraphrase: 'What hardware do I bring to the sales pitch?' },
  { fact: 'Search indexing runs nightly at 2am UTC.', keyword: 'When does search indexing run?', paraphrase: 'Why are new documents not findable until the next day?' },
  { fact: 'The design system uses an 8 pixel grid.', keyword: 'What grid does the design system use?', paraphrase: 'How much padding should this card have?' },
  { fact: 'The payment provider sandbox resets every Monday.', keyword: 'When does the payment sandbox reset?', paraphrase: 'Why did my test cards vanish over the weekend?' },
  { fact: 'The user walks the dog at 7am and is offline until 8.', keyword: 'When does the user walk the dog?', paraphrase: 'Is early morning a good time to call?' },
  { fact: 'Feature flags are reviewed on the first of each month.', keyword: 'When are feature flags reviewed?', paraphrase: 'When do stale toggles get cleaned up?' },
  { fact: 'The translation vendor needs five working days.', keyword: 'How long does the translation vendor need?', paraphrase: 'What is the lead time for localized copy?' },
  { fact: 'The data warehouse keeps raw events for 90 days.', keyword: 'How long does the data warehouse keep raw events?', paraphrase: 'Can I still query clicks from last spring?' },
];

const stopwords = new Set('a an and any are as at be can do does for from go goes how i if in is it me my need of on or our over should so that the this to until up use was we what when where which who why will with'.split(' '));
const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const db = new Database(':memory:');
db.exec(`CREATE VIRTUAL TABLE facts USING fts5(text, tokenize = 'porter unicode61')`);
const insert = db.prepare('INSERT INTO facts (rowid, text) VALUES (?, ?)');
cases.forEach(({ fact }, index) => insert.run(index, fact));

type Retrieve = (question: string) => string[];
const search = (query: string, k: number) =>
  query === '' ? [] : db.prepare<[string, number], { text: string }>('SELECT text FROM facts WHERE facts MATCH ? ORDER BY rank LIMIT ?').all(query, k).map((row) => row.text);
const quoted = (list: string[]) => list.map((word) => `"${word}"`);
const terms = (question: string) => quoted(words(question).filter((word) => !stopwords.has(word)));

const strategies: Record<string, Retrieve> = {
  'markdown (all facts)': () => cases.map(({ fact }) => fact),
  'fts5 AND, k=5': (q) => search(terms(q).join(' AND '), 5),
  'fts5 OR, k=3': (q) => search(terms(q).join(' OR '), 3),
  'fts5 OR, k=5': (q) => search(terms(q).join(' OR '), 5),
};

const rows = Object.entries(strategies).map(([strategy, retrieve]) => {
  const score = (pick: (c: Case) => string) => {
    let hits = 0;
    let tokens = 0;
    for (const c of cases) {
      const found = retrieve(pick(c));
      if (found.includes(c.fact)) hits++;
      tokens += estimateTokens(found.map((fact) => `- ${fact}\n`).join(''));
    }
    return { recall: `${hits}/${cases.length}`, tokens: tokens / cases.length };
  };
  const keyword = score((c) => c.keyword);
  const paraphrase = score((c) => c.paraphrase);
  return { strategy, keywordRecall: keyword.recall, paraphraseRecall: paraphrase.recall, meanTokensPerQuestion: Math.round((keyword.tokens + paraphrase.tokens) / 2) };
});

console.log(JSON.stringify({ machine: machine(), facts: cases.length, tokenEstimate: 'characters / 4', rows }, null, 2));
