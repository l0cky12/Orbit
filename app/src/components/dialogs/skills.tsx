import { useEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { slugOf } from "../../core/skills/slug";
import type { Skill, SkillSummary } from "../../core/skills/types";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { skills, useSkills } from "../../ui/skills";
import { ask, Field, textIn } from "./form";
import { Row, Section } from "./setting-rows";

const AreaField = ({ label, ...area }: ComponentProps<"textarea"> & { label: string }) => (
  <label className="field">
    <span>{label}</span>
    <textarea {...area} />
  </label>
);

const askDelete = ({ slug, name }: SkillSummary, onDeleted: () => void) =>
  ask({
    title: `Delete ${name}?`,
    text: `This deletes the folder ${slug} with its SKILL.md and helper files. You can't undo this.`,
    confirm: "Delete",
    danger: true,
    onSubmit: () =>
      void skills.remove(slug).then(
        () => {
          toast(`Deleted ${name}`);
          onDeleted();
        },
        (error: unknown) => toast(troubleOf(error)),
      ),
  });

function Editor({ skill, onClose }: { skill: Skill | null; onClose: () => void }) {
  const [name, setName] = useState(skill?.name ?? "");
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.focus(), []);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const text = { name: name.trim(), description: textIn(typed, "description").trim(), instructions: textIn(typed, "instructions").trim() };
    setBusy(true);
    setTrouble(null);
    try {
      await (skill ? skills.save(skill.slug, text) : skills.create(textIn(typed, "folder"), text));
      toast(`Saved ${text.name}`);
      onClose();
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };

  return (
    <form className="skill-editor" ref={form} onSubmit={(event) => void onSubmit(event)}>
      <Field label="Name" name="name" maxLength={80} required value={name} onChange={({ target }) => setName(target.value)} />
      {!skill && (
        <Field
          label="Folder"
          name="folder"
          maxLength={64}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          title="Lowercase letters and digits, with single hyphens between them"
          spellCheck={false}
          required
          value={folder ?? slugOf(name)}
          onChange={({ target }) => setFolder(target.value)}
        />
      )}
      <AreaField label="When to use it" name="description" rows={2} maxLength={1024} required defaultValue={skill?.description} />
      <AreaField label="Instructions, in Markdown" name="instructions" rows={12} required defaultValue={skill?.instructions} />
      {skill && skill.files.length > 0 && <p>Helper files: {skill.files.join(", ")}</p>}
      {trouble && <p className="skill-trouble" role="alert">{trouble}</p>}
      <footer>
        {skill && (
          <button type="button" className="pill is-danger" disabled={busy} onClick={() => askDelete(skill, onClose)}>
            Delete
          </button>
        )}
        <button type="button" className="pill is-quiet" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="pill is-solid" disabled={busy}>Save skill</button>
      </footer>
    </form>
  );
}

function SkillRows({ onOpen }: { onOpen: (skill: Skill) => void }) {
  const { list } = useSkills();
  const [opening, setOpening] = useState(false);
  if (!list) return null;
  const open = async (slug: string) => {
    setOpening(true);
    try {
      onOpen(await skills.read(slug));
    } catch (error) {
      toast(troubleOf(error));
      setOpening(false);
    }
  };
  return (
    <>
      {list.skills.length > 0 ? (
        <Section title="Your skills">
          {list.skills.map(({ slug, name, description }) => (
            <Row key={slug} label={name} note={description}>
              <button className="pill is-quiet" data-skill={slug} aria-label={`Edit ${name}`} disabled={opening} onClick={() => void open(slug)}>
                Edit
              </button>
            </Row>
          ))}
        </Section>
      ) : (
        <p>There are no skills yet.</p>
      )}
      {list.broken.length > 0 && (
        <Section title="Skills with a problem">
          {list.broken.map(({ folder, problem }) => <Row key={folder} label={folder} note={problem}>{null}</Row>)}
        </Section>
      )}
    </>
  );
}

export function Skills() {
  const { loading, trouble } = useSkills();
  const [editing, setEditing] = useState<{ readonly skill: Skill | null } | null>(null);
  useEffect(() => void skills.load(), []);
  if (editing) return <Editor skill={editing.skill} onClose={() => setEditing(null)} />;
  return (
    <div className="skills" aria-busy={loading}>
      <header>
        <p>A skill is a Markdown playbook. Your Bots see each name and when to use it, and read the rest when a task needs it.</p>
        <button className="pill is-solid" data-action="new-skill" onClick={() => setEditing({ skill: null })}>New skill</button>
      </header>
      {trouble && <p className="skill-trouble" role="alert">{trouble}</p>}
      <SkillRows onOpen={(skill) => setEditing({ skill })} />
    </div>
  );
}
