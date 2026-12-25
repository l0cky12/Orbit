import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { pendingIn } from "../../core/skills/pulled";
import type { PulledSkill, SkillDecision, SkillReview, SkillSummary } from "../../core/skills/types";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { pulledSkills, usePulledSkills, useSkills } from "../../ui/skills";
import { AreaField } from "./form";
import { Row, Section } from "./setting-rows";

export interface Reviewed {
  readonly pulled: PulledSkill;
  readonly review: SkillReview;
}

const DECISIONS = [
  { decision: "reject", label: "Reject", done: "Rejected", state: "rejected", look: "is-quiet" },
  { decision: "approve", label: "Approve", done: "Approved", state: "approved", look: "is-solid" },
] as const;
const decisionsFor = ({ state }: PulledSkill) => DECISIONS.filter((choice) => choice.state !== state);

async function decide({ id, name }: PulledSkill, decision: SkillDecision, done: string) {
  const decided = await pulledSkills.decide(id, decision);
  if (decided) toast(`${done} ${name}`);
  return decided;
}

function hintOf(skill: PulledSkill, own: readonly SkillSummary[], all: readonly PulledSkill[]) {
  if (own.some(({ slug }) => slug === skill.slug)) return `Your own ${skill.slug} skill is used instead. `;
  if (skill.state === "approved") return "";
  const other = all.find(({ slug, state }) => slug === skill.slug && state === "approved");
  if (other) return `Approve it to replace the ${skill.slug} skill from ${other.provider}. `;
  return skill.isUpdate ? "It changed after you approved it. " : "";
}

export function PendingCount() {
  const pending = pendingIn(usePulledSkills().list).length;
  return pending > 0 && <span className="pending-count" aria-label={`${pending} waiting for approval`}>{pending}</span>;
}

interface PulledRowsProps {
  readonly title: string;
  readonly state: PulledSkill["state"];
  readonly onReview: (reviewed: Reviewed) => void;
}

export function PulledRows({ title, state, onReview }: PulledRowsProps) {
  const { list } = usePulledSkills();
  const usable = useSkills().list?.skills ?? [];
  const [opening, setOpening] = useState(false);
  const all = list?.skills ?? [];
  const shown = all.filter((skill) => skill.state === state);
  if (shown.length === 0) return null;
  const own = usable.filter(({ provider }) => !provider);

  const review = async (pulled: PulledSkill) => {
    if (opening) return;
    setOpening(true);
    try {
      onReview({ pulled, review: await pulledSkills.read(pulled.id) });
    } catch (error) {
      toast(troubleOf(error));
      setOpening(false);
    }
  };
  const onReject = (event: MouseEvent<HTMLElement>, skill: PulledSkill) => {
    /* The row moves to another section, so the focus goes to a row that stays, or to the page. */
    const row = event.currentTarget.closest(".setting-row");
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>("button");
    (next ?? row?.closest<HTMLElement>(".skills"))?.focus();
    void decide(skill, "reject", "Rejected");
  };

  return (
    <Section title={title}>
      {shown.map((skill) => {
        const { id, slug, name, description, provider, folder } = skill;
        const isUsed = state === "approved" && !own.some((mine) => mine.slug === slug);
        return (
          <Row key={id} label={name} note={`${hintOf(skill, own, all)}From ${provider}. ${description}`} source={folder}>
            <div className="skill-actions">
              <button
                className={state === "pending" ? "pill is-solid" : "pill is-quiet"}
                data-pulled={id}
                data-skill={isUsed ? slug : undefined}
                aria-label={`Review ${name} from ${provider}`}
                aria-disabled={opening}
                onClick={() => void review(skill)}
              >
                Review
              </button>
              {state !== "rejected" && (
                <button className="pill is-quiet" data-decision="reject" aria-label={`Reject ${name} from ${provider}`} onClick={(event) => onReject(event, skill)}>
                  Reject
                </button>
              )}
            </div>
          </Row>
        );
      })}
    </Section>
  );
}

/** The only place to approve a skill, because it shows everything that a Bot can read of it. */
export function PulledReview({ pulled, review, onClose }: Reviewed & { onClose: () => void }) {
  const { trouble } = usePulledSkills();
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current?.querySelector("textarea")?.focus(), []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || busy) return;
    /* Escape goes back to the list first. Without this, the browser closes all of Settings. */
    event.preventDefault();
    onClose();
  };
  const onDecide = async (decision: SkillDecision, done: string) => {
    setBusy(true);
    if (await decide(pulled, decision, done)) onClose();
    else setBusy(false);
  };
  return (
    <div className="skill-editor" role="group" aria-label={`Review ${pulled.name}`} ref={root} onKeyDown={onKeyDown}>
      <h3>{pulled.name}</h3>
      <p>From {pulled.provider}: <code>{pulled.folder}</code></p>
      <AreaField label="SKILL.md" rows={14} readOnly value={review.source} />
      {review.files.map(({ name, text }) => <AreaField key={name} label={name} rows={8} readOnly value={text} />)}
      {trouble && <p className="skill-trouble" role="alert">{trouble}</p>}
      <footer>
        <button type="button" className="pill is-quiet" disabled={busy} onClick={onClose}>Back</button>
        {decisionsFor(pulled).map(({ decision, label, done, look }) => (
          <button key={decision} type="button" className={`pill ${look}`} data-decision={decision} disabled={busy} onClick={() => void onDecide(decision, done)}>
            {label}
          </button>
        ))}
      </footer>
    </div>
  );
}
