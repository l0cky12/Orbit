// Checks where each saved fact came from by reading SQLite directly. It shares no code with the daemon on purpose.
//   node scripts/memory-sharing/check-links.mjs <agentd.sqlite>
import Database from 'better-sqlite3';

const plain = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[*_`~>#]/g, '').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ').trim().replace(/[\s.,;!]+$/, '');

function checkLinks(path) {
  const db = new Database(path, { readonly: true });
  const problems = [];
  let checked = 0;
  try {
    const events = db.prepare('SELECT seq, session_id, kind, body FROM events').all().map((row) => ({ ...row, body: JSON.parse(row.body) }));
    const bySeq = new Map(events.map((event) => [event.seq, event]));
    const sessions = new Set(events.map(({ session_id: id }) => id));
    const isCall = (id) => events.some((event) => event.session_id === id && event.kind === 'session_created' && event.body.origin?.kind === 'call');
    const facts = db.prepare('SELECT * FROM memories').all();
    const ids = new Set(facts.map(({ id }) => id));
    for (const fact of facts) {
      const name = `fact ${fact.id} (${fact.text})`;
      const sources = db.prepare('SELECT * FROM memory_sources WHERE memory_id = ?').all(fact.id);
      if (sources.length === 0) problems.push(`${name} has no source`);
      for (const relation of db.prepare('SELECT * FROM memory_relations WHERE fact_id = ?').all(fact.id)) {
        if (!ids.has(relation.other_id)) problems.push(`${name} was replaced or marked, but by nothing that exists`);
        const decided = db.prepare('SELECT memory_id FROM memory_sources WHERE id = ?').get(relation.source_id);
        if (![relation.fact_id, relation.other_id].includes(decided?.memory_id)) problems.push(`${name} was replaced or marked, but no source of the two facts says so`);
      }
      const wasEdited = sources.some(({ session_id: id }) => id === 'api');
      for (const source of sources.filter(({ session_id: id }) => id !== 'api')) {
        if (!sessions.has(source.session_id)) continue; // The chat was left on another computer.
        checked++;
        const call = events.find((event) => event.session_id === source.session_id && event.kind === 'tool_call' && event.body.callId === source.call_id);
        if (!call) problems.push(`${name} names a call that is not in the log`);
        else if (!wasEdited && plain(call.body.input?.fact) !== plain(fact.text)) problems.push(`${name} names a call that saved something else`);
        const isShared = fact.scope === null && source.saved_by !== null && call?.body.sharing !== undefined;
        if (!isShared) continue;
        const from = bySeq.get(source.seq);
        if (!from) problems.push(`${name} is shared, but its source is not in the log`);
        else if (source.kind === 'said' && !(from.kind === 'turn_started' && from.body.userStarted && !from.body.from)) problems.push(`${name} says that the user said it, but its source is not a message of the user`);
        else if (['web', 'file', 'message'].includes(source.kind) && from.kind !== 'tool_result') problems.push(`${name} says that it is from a ${source.kind}, but its source is not something a Bot read`);
        else if (isCall(from.session_id)) { if (source.passage !== null) problems.push(`${name} keeps words of a call`); }
        else if (!plain(from.kind === 'tool_result' ? from.body.output : from.body.text).includes(plain(source.passage))) problems.push(`${name} quotes words that its source does not contain`);
      }
    }
  } finally {
    db.close();
  }
  return { checked, problems };
}

const { checked, problems } = checkLinks(process.argv[2]);
console.log(JSON.stringify({ checked, problems }));
if (problems.length > 0) process.exitCode = 1;
