import { useEffect, useRef, useState, type FormEvent } from "react";
import { DUPLICATE_RULE, duplicateGroups } from "../../core/memories/duplicates";
import { doneIn, factCount, troubleIn, type Outcome } from "../../core/memories/store";
import { countEntries, exportMemories, readMemoryFile, type ImportEntry } from "../../core/memories/transfer";
import { dateText, endOf, limitsOf, ownerOf, SHARING_RULES, sourceText } from "../../core/memories/trace";
import { CATEGORY_NAMES, MEMORY_CATEGORIES, type Memory as SavedMemory, type MemoryCategory, type MemorySource, type OldMemory } from "../../core/memories/types";
import { troubleOf } from "../../native/bridge";
import { saveTransfer } from "./export-parts";
import { memories, useMemories } from "../../ui/memories";
import { useWorld } from "../../ui/session";
import { closeDialog, toast } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { openRoom } from "../multi-agent/state";
import { ask, Field, textIn } from "./form";
import { openMessage } from "./open-message";
import { PickButton, PickRow, Row, Section, type Choice } from "./setting-rows";

const CATEGORY_CHOICES: readonly Choice<MemoryCategory>[] = MEMORY_CATEGORIES.map((value) => ({ value, label: CATEGORY_NAMES[value] }));
const FILTER_CHOICES: readonly Choice<MemoryCategory | null>[] = [{ value: null, label: "All categories" }, ...CATEGORY_CHOICES];

function AddFact() {
  const [category, setCategory] = useState<MemoryCategory>("user_profile");
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const typed = new FormData(form);
    const text = textIn(typed, "fact").trim();
    const subject = textIn(typed, "subject").trim();
    if (!text) return;
    setBusy(true);
    setTrouble(null);
    try {
      await memories.add({ text, category, ...(subject && { subject }) });
      form.reset();
      toast("Saved to memory");
    } catch (error) {
      setTrouble(troubleOf(error));
    }
    setBusy(false);
  };
  return (
    <form className="memory-add" onSubmit={(event) => void onSubmit(event)}>
      <Section title="Add a fact">
        <div className="memory-fields">
          <Field label="Fact" name="fact" maxLength={500} disabled={busy} required />
          <Field label="Who or what it is about (optional)" name="subject" maxLength={80} disabled={busy} />
        </div>
        <PickRow label="Category" name="memory-category" disabled={busy} choices={CATEGORY_CHOICES} value={category} onPick={setCategory} />
        <Row label="Don't save passwords, keys or card numbers">
          <button className="pill is-solid" disabled={busy}>Save fact</button>
        </Row>
      </Section>
      {trouble && <p className="memory-trouble" role="alert">{trouble}</p>}
    </form>
  );
}

const askDelete = ({ id, text }: SavedMemory) =>
  ask({
    title: "Delete this fact?",
    text,
    confirm: "Delete",
    danger: true,
    onSubmit: () =>
      void memories.remove(id).then(
        () => toast("Deleted from memory"),
        (error: unknown) => toast(troubleOf(error)),
      ),
  });

const askDeleteMany = (count: number, text: string, onSubmit: () => void) =>
  ask({ title: `Delete ${factCount(count)}?`, text, confirm: `Delete ${factCount(count)}`, danger: true, onSubmit });

const noteOf = (memory: SavedMemory, scope: string) =>
  [scope, memory.subject, CATEGORY_NAMES[memory.category], dateText(memory.updatedAt), ...limitsOf(memory)].filter(Boolean).join(" · ");

type ScopeName = (memory: SavedMemory) => string;

function useScopeName(): ScopeName {
  const bots = useWorld((world) => world.bots);
  return ({ scope }) => (scope === null ? "All your Bots" : `Only ${bots.find(({ id }) => id === scope)?.name ?? "a deleted Bot"}`);
}

type Mode =
  | { readonly kind: "list" }
  | { readonly kind: "select"; readonly chosen: ReadonlySet<number> }
  | { readonly kind: "duplicates"; readonly groups: readonly (readonly SavedMemory[])[] }
  | { readonly kind: "import"; readonly name: string; readonly entries: readonly ImportEntry[] };

const LIST: Mode = { kind: "list" };

const groupCount = (count: number) => (count ? `${count} group${count === 1 ? "" : "s"} of near-duplicates.` : "No near-duplicates.");

function FactText({ memory, scopeOf }: { memory: SavedMemory; scopeOf: ScopeName }) {
  return (
    <span>
      <b>{memory.text}</b>
      <small>{noteOf(memory, scopeOf(memory))}</small>
    </span>
  );
}

function openSource({ open }: MemorySource) {
  if (!open) return;
  // Settings covers the chat.
  closeDialog();
  if (open.kind === "room") openRoom(open.roomId);
  else openMessage(open.botId, open.itemId);
}

/** Who saved a fact, when, and the way to where they heard it. */
function Sources({ sources }: { sources: readonly MemorySource[] }) {
  const bots = useWorld((world) => world.bots);
  const nameOf = (id: string) => bots.find((bot) => bot.id === id)?.name ?? null;
  return sources.map((source, index) => {
    const { label, note } = sourceText(source, nameOf);
    const canOpen = source.open?.kind === "room" || (source.open !== undefined && nameOf(source.open.botId) !== null);
    return canOpen ? (
      <button type="button" className="memory-source" data-memory-source key={index} title={source.passage} onClick={() => openSource(source)}>{label} · {note}</button>
    ) : (
      <small className="memory-source" data-memory-source key={index} title={source.passage}>{label} · {note}</small>
    );
  });
}

function SharingRules() {
  return (
    <details className="memory-rules">
      <summary>What your Bots share with each other</summary>
      {SHARING_RULES.map(([title, rules]) => (
        <div key={title}>
          <h4>{title}</h4>
          <ul>{rules.map((rule) => <li key={rule}>{rule}</li>)}</ul>
        </div>
      ))}
    </details>
  );
}

function History({ history, facts, scopeOf }: { history: readonly OldMemory[]; facts: readonly SavedMemory[]; scopeOf: ScopeName }) {
  if (history.length === 0) return null;
  return (
    <details className="memory-history" data-memory-history>
      <summary>Earlier facts ({history.length}). No Bot uses them now.</summary>
      <div className="setting-card">
        {history.map((memory) => (
          <div className="setting-row" data-old-memory={memory.id} key={memory.id}>
            <span>
              <b>{memory.text}</b>
              <small>{noteOf(memory, scopeOf(memory))}</small>
              <small>{endOf(memory, [...facts, ...history])}</small>
            </span>
            <button className="round" aria-label={`Delete ${memory.text}`} onClick={() => askDelete(memory)}><Icon name="trash" size={16} /></button>
          </div>
        ))}
      </div>
    </details>
  );
}

const askPrivate = ({ id, text }: SavedMemory, owner: string) =>
  ask({
    title: `Keep this fact with ${owner} only?`,
    text: `“${text}” Your other Bots stop using it. If it replaced an earlier fact, that one comes back.`,
    confirm: "Keep it private",
    onSubmit: () =>
      void memories.makePrivate(id).then(
        () => toast(`Only ${owner} has the fact now`),
        (error: unknown) => toast(troubleOf(error)),
      ),
  });

interface GroupProps {
  group: readonly SavedMemory[];
  scopeOf: ScopeName;
  busy: boolean;
  onKeep: (kept: SavedMemory) => void;
}

function DuplicateGroup({ group, scopeOf, busy, onKeep }: GroupProps) {
  const [keep, setKeep] = useState(group[0]?.id);
  const kept = group.find(({ id }) => id === keep);
  return (
    <div className="setting-card" data-duplicate-group>
      {group.map((memory) => (
        <label className="setting-row" data-duplicate={memory.id} key={memory.id}>
          <input type="radio" name={`keep-${group[0]?.id}`} checked={memory.id === keep} onChange={() => setKeep(memory.id)} />
          <FactText memory={memory} scopeOf={scopeOf} />
        </label>
      ))}
      <Row label="Keep the chosen fact">
        <button className="pill is-danger" data-memory-tool="keep-one" disabled={busy || !kept} onClick={() => kept && onKeep(kept)}>
          Delete {factCount(group.length - 1)}
        </button>
      </Row>
    </div>
  );
}

const entryNote = (entry: ImportEntry) =>
  entry.state === "invalid"
    ? `Skipped: it ${entry.reason}`
    : entry.state === "duplicate"
      ? `Skipped: matches "${entry.like}"`
      : ["New", entry.fact.subject, CATEGORY_NAMES[entry.fact.category]].filter(Boolean).join(" · ");

interface PreviewProps {
  name: string;
  entries: readonly ImportEntry[];
  busy: boolean;
  onImport: () => void;
  onCancel: () => void;
}

function ImportPreview({ name, entries, busy, onImport, onCancel }: PreviewProps) {
  const count = countEntries(entries);
  return (
    <div className="setting-card" data-import-preview>
      <p className="memory-note" role="status">
        {name}: {count.new} new, {count.duplicate} already saved, {count.invalid} invalid. Imported facts reach every Bot.
      </p>
      {entries.map((entry, index) => (
        <div className="setting-row" data-import-entry={entry.state} key={index}>
          <span>
            <b>{entry.state === "invalid" ? `Entry ${entry.position}` : entry.fact.text}</b>
            <small>{entryNote(entry)}</small>
          </span>
        </div>
      ))}
      <footer className="dialog-actions">
        <button className="pill is-quiet" disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="pill is-solid" data-memory-tool="import-new" disabled={busy || !count.new} onClick={onImport}>
          Import {factCount(count.new)}
        </button>
      </footer>
    </div>
  );
}

export function Memory() {
  const { found, query, trace, trouble } = useMemories();
  const bots = useWorld((world) => world.bots);
  const scopeOf = useScopeName();
  const [category, setCategory] = useState<MemoryCategory | null>(null);
  const [mode, setMode] = useState<Mode>(LIST);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => void memories.search(""), []);
  const shown = found?.filter((memory) => !category || memory.category === category) ?? null;
  const isFiltered = query.trim() !== "" || category !== null;
  const chosen = mode.kind === "select" ? mode.chosen : null;
  const picked = chosen && shown ? shown.filter(({ id }) => chosen.has(id)) : [];
  const allPicked = !!shown?.length && picked.length === shown.length;

  const sourcesOf = (id: number) => trace.sources.filter(({ memoryId }) => memoryId === id);
  const ownerName = (id: number) => bots.find((bot) => bot.id === ownerOf(sourcesOf(id)))?.name;
  const disagrees = ({ disagreesWith }: SavedMemory) => found?.find(({ id }) => id === disagreesWith)?.text;

  const show = (next: Mode) => {
    setNotice(null);
    setMode(next);
  };
  const report = (outcome: Outcome<Pick<SavedMemory, "text">>, verb: string) => {
    if (outcome.done) toast(doneIn(outcome, verb));
    setNotice(troubleIn(outcome, verb));
  };
  async function bulk<T extends Pick<SavedMemory, "text">>(work: () => Promise<Outcome<T>>, then: (outcome: Outcome<T>) => void) {
    setBusy(true);
    try {
      then(await work());
    } finally {
      setBusy(false);
    }
  }
  const findDuplicates = () =>
    memories.everything().then(
      (all) => setMode({ kind: "duplicates", groups: duplicateGroups(all) }),
      (error: unknown) => setNotice(troubleOf(error)),
    );
  const select = (ids: Iterable<number>) => setMode({ kind: "select", chosen: new Set(ids) });
  const toggle = (id: number) => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    select(next);
  };
  const deletePicked = () =>
    askDeleteMany(picked.length, "This can't be undone.", () =>
      void bulk(() => memories.removeMany(picked), (outcome) => {
        select(outcome.failed.map(({ fact }) => fact.id));
        report(outcome, "Deleted");
      }),
    );
  const keepOnly = (group: readonly SavedMemory[], kept: SavedMemory) =>
    askDeleteMany(group.length - 1, `Keeps "${kept.text}".`, () =>
      void bulk(() => memories.removeMany(group.filter(({ id }) => id !== kept.id)), (outcome) => {
        report(outcome, "Deleted");
        void findDuplicates();
      }),
    );
  async function preview(upload: File) {
    try {
      const read = await readMemoryFile(upload, await memories.everything());
      if (read.ok) show({ kind: "import", name: upload.name, entries: read.entries });
      else setNotice(read.reason);
    } catch (error) {
      setNotice(troubleOf(error));
    }
  }
  const importNew = (entries: readonly ImportEntry[]) =>
    void bulk(() => memories.addMany(entries.flatMap((entry) => (entry.state === "new" ? [entry.fact] : []))), (outcome) => {
      setMode(LIST);
      report(outcome, "Imported");
    });

  const problem = notice ?? trouble;
  const problemLine = problem && <p className="memory-trouble" role="alert">{problem}</p>;

  return (
    <div className="memories">
      <p>All your Bots use a fact you add here. Bots also share useful facts with each other, and each fact shows where it came from.</p>
      <SharingRules />
      <AddFact />
      <section>
        <h3>Saved facts</h3>
        <input
          ref={file} type="file" accept=".json,application/json" hidden data-memory-file
          onChange={({ currentTarget }) => {
            const upload = currentTarget.files?.[0];
            currentTarget.value = "";
            if (upload) void preview(upload);
          }}
        />
        {mode.kind === "duplicates" ? (
          <>
            <div className="memory-tools">
              <p role="status">{groupCount(mode.groups.length)} {DUPLICATE_RULE}</p>
              <button className="pill is-quiet" data-memory-tool="done" disabled={busy} onClick={() => show(LIST)}>Done</button>
            </div>
            {problemLine}
            {mode.groups.map((group) => (
              <DuplicateGroup key={group.map(({ id }) => id).join()} group={group} scopeOf={scopeOf} busy={busy} onKeep={(kept) => keepOnly(group, kept)} />
            ))}
          </>
        ) : mode.kind === "import" ? (
          <ImportPreview name={mode.name} entries={mode.entries} busy={busy} onImport={() => importNew(mode.entries)} onCancel={() => show(LIST)} />
        ) : (
          <>
            <div className="memory-search">
              <label className="library-search">
                <Icon name="search" size={16} />
                <input type="search" placeholder="Search memory" aria-label="Search memory" value={query} onChange={({ target }) => void memories.search(target.value)} />
              </label>
              <PickButton label="Show" name="memory-filter" choices={FILTER_CHOICES} value={category} onPick={setCategory} />
            </div>
            {chosen ? (
              <div className="memory-tools">
                <label className="memory-check">
                  <input type="checkbox" data-select-all disabled={!shown?.length} checked={allPicked} onChange={() => select(allPicked ? [] : (shown ?? []).map(({ id }) => id))} />
                  Select all shown
                </label>
                <span role="status">{picked.length} selected</span>
                <button className="pill is-danger" data-memory-tool="delete-selected" disabled={busy || !picked.length} onClick={deletePicked}>
                  Delete selected
                </button>
                <button className="pill is-quiet" data-memory-tool="done" disabled={busy} onClick={() => show(LIST)}>Done</button>
              </div>
            ) : (
              <div className="memory-tools">
                <button className="pill is-quiet" data-memory-tool="select" disabled={!shown?.length} onClick={() => show({ kind: "select", chosen: new Set() })}>
                  Select
                </button>
                <button className="pill is-quiet" data-memory-tool="duplicates" onClick={() => void findDuplicates()}>Find duplicates</button>
                <button className="pill is-quiet" data-memory-tool="export" disabled={!shown?.length} onClick={() => shown && saveTransfer(exportMemories(shown, new Date()))}>
                  <Icon name="download" size={15} />
                  {isFiltered ? "Export shown" : "Export all"}
                </button>
                <button className="pill is-quiet" data-memory-tool="import" onClick={() => file.current?.click()}>Import</button>
              </div>
            )}
            {problemLine}
            {shown?.length === 0 && <p role="status">{isFiltered ? "No fact matches." : "Nothing is saved yet."}</p>}
            {shown && shown.length > 0 && (
              <div className="setting-card">
                {shown.map((memory) =>
                  chosen ? (
                    <label className="setting-row" data-memory={memory.id} key={memory.id}>
                      <input type="checkbox" checked={chosen.has(memory.id)} onChange={() => toggle(memory.id)} />
                      <FactText memory={memory} scopeOf={scopeOf} />
                    </label>
                  ) : (
                    <div className="setting-row" data-memory={memory.id} key={memory.id}>
                      <span>
                        <b>{memory.text}</b>
                        <small>{noteOf(memory, scopeOf(memory))}</small>
                        {disagrees(memory) && <small>Disagrees with “{disagrees(memory)}”. Both stay.</small>}
                        <Sources sources={sourcesOf(memory.id)} />
                      </span>
                      {memory.scope === null && ownerName(memory.id) && (
                        <button className="round" aria-label={`Keep ${memory.text} with one Bot`} title="Keep with one Bot" onClick={() => askPrivate(memory, ownerName(memory.id) ?? "")}>
                          <Icon name="shield" size={16} />
                        </button>
                      )}
                      <button className="round" aria-label={`Delete ${memory.text}`} onClick={() => askDelete(memory)}>
                        <Icon name="trash" size={16} />
                      </button>
                    </div>
                  ),
                )}
              </div>
            )}
            {!chosen && !isFiltered && <History history={trace.history} facts={found ?? []} scopeOf={scopeOf} />}
          </>
        )}
      </section>
    </div>
  );
}
