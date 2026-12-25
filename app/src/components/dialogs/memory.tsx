import { useEffect, useState, type FormEvent } from "react";
import { CATEGORY_NAMES, MEMORY_CATEGORIES, type Memory as SavedMemory, type MemoryCategory } from "../../core/memories/types";
import { troubleOf } from "../../native/bridge";
import { memories, useMemories } from "../../ui/memories";
import { useWorld } from "../../ui/session";
import { toast } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { ask, Field, textIn } from "./form";
import { PickButton, PickRow, Row, Section, type Choice } from "./setting-rows";

const CATEGORY_CHOICES: readonly Choice<MemoryCategory>[] = MEMORY_CATEGORIES.map((value) => ({ value, label: CATEGORY_NAMES[value] }));
const FILTER_CHOICES: readonly Choice<MemoryCategory | null>[] = [{ value: null, label: "All categories" }, ...CATEGORY_CHOICES];

function AddFact() {
  const [category, setCategory] = useState<MemoryCategory>("user_profile");
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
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
          <Field label="Fact" name="fact" maxLength={500} required />
          <Field label="Who or what it is about (optional)" name="subject" maxLength={80} />
        </div>
        <PickRow label="Category" name="memory-category" choices={CATEGORY_CHOICES} value={category} onPick={setCategory} />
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

const dayOf = (at: string) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const noteOf = ({ category, subject, updatedAt }: SavedMemory, scope: string) =>
  [scope, subject, CATEGORY_NAMES[category], dayOf(updatedAt)].filter(Boolean).join(" · ");

function useScopeName(): (memory: SavedMemory) => string {
  const bots = useWorld((world) => world.bots);
  return ({ scope }) => (scope === null ? "Every Bot" : `Only ${bots.find(({ id }) => id === scope)?.name ?? "a deleted Bot"}`);
}

export function Memory() {
  const { found, query, trouble } = useMemories();
  const scopeOf = useScopeName();
  const [category, setCategory] = useState<MemoryCategory | null>(null);
  useEffect(() => void memories.search(""), []);
  const shown = found?.filter((memory) => !category || memory.category === category);
  const isFiltered = query.trim() !== "" || category !== null;

  return (
    <div className="memories">
      <p>A fact you add here reaches every Bot. A fact a Bot saves in its chat stays with that Bot. A Bot asks you before it saves or deletes one.</p>
      <AddFact />
      <section>
        <h3>Saved facts</h3>
        <div className="memory-search">
          <label className="library-search">
            <Icon name="search" size={16} />
            <input type="search" placeholder="Search memory" aria-label="Search memory" value={query} onChange={({ target }) => void memories.search(target.value)} />
          </label>
          <PickButton label="Show" name="memory-filter" choices={FILTER_CHOICES} value={category} onPick={setCategory} />
        </div>
        {trouble && <p className="memory-trouble" role="alert">{trouble}</p>}
        {shown?.length === 0 && <p role="status">{isFiltered ? "No fact matches." : "Nothing is saved yet."}</p>}
        {shown && shown.length > 0 && (
          <div className="setting-card">
            {shown.map((memory) => (
              <div className="setting-row" data-memory={memory.id} key={memory.id}>
                <span>
                  <b>{memory.text}</b>
                  <small>{noteOf(memory, scopeOf(memory))}</small>
                </span>
                <button className="round" aria-label={`Delete ${memory.text}`} onClick={() => askDelete(memory)}>
                  <Icon name="trash" size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
