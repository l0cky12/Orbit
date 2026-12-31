import { useEffect, useRef, type SyntheticEvent } from "react";
import type { Introduction } from "../../core/introduction";
import { BOT_NAME_LIMIT } from "../../core/types";
import { introduction } from "../../ui/introduction";
import { followPointer } from "../Avatar";
import { Shapes, type Face } from "../dialogs/look-picker";
import { TOPICS } from "./topics";

const NAME_LIMIT = 60;
const LETTER = 8;

/** The Bot looks at the end of what the user types. */
function lookAt({ currentTarget }: SyntheticEvent<HTMLInputElement>) {
  const { left, top, width, height } = currentTarget.getBoundingClientRect();
  followPointer({ clientX: left + Math.min(width, 14 + currentTarget.value.length * LETTER), clientY: top + height / 2 });
}

/** The first page of a first setup. Every answer is optional and is kept as it is given. */
export function About({ answers, look, onLook, onDone }: { answers: Introduction; look: Face; onLook: () => void; onDone: () => void }) {
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const { name = "", botName = "", topics = [] } = answers;
  const toggle = (id: string) => introduction.write({ topics: topics.includes(id) ? topics.filter((each) => each !== id) : [...topics, id] });
  return (
    <form
      id="about-you"
      className="onboarding-about"
      onSubmit={(event) => {
        event.preventDefault();
        onDone();
      }}
    >
      <div className="onboarding-names">
        <label className="field">
          <span>Your name</span>
          <input
            ref={first} name="name" type="text" autoComplete="off" spellCheck={false} maxLength={NAME_LIMIT} aria-describedby="onboarding-lead name-use" value={name}
            onFocus={lookAt} onChange={(event) => { introduction.write({ name: event.target.value }); lookAt(event); }}
          />
          <small id="name-use">You can delete it in Memory.</small>
        </label>
        <label className="field">
          <span>Name your Bot</span>
          <input
            name="bot-name" type="text" autoComplete="off" spellCheck={false} maxLength={BOT_NAME_LIMIT} placeholder="Chief of Staff" value={botName}
            onFocus={lookAt} onChange={(event) => { introduction.write({ botName: event.target.value }); lookAt(event); }}
          />
        </label>
      </div>
      <section aria-labelledby="look-title">
        <h3 id="look-title">Choose its look</h3>
        <Shapes look={look} onChoose={({ shape, color }) => { introduction.write({ ...(shape && { shape }), ...(color && { color }) }); onLook(); }} />
      </section>
      <section aria-labelledby="topics-title">
        <h3 id="topics-title">What do you want help with?</h3>
        <div className="onboarding-topics" role="group" aria-labelledby="topics-title">
          {TOPICS.map(({ id, label }) => (
            <button type="button" className="pill is-quiet" data-topic={id} aria-pressed={topics.includes(id)} key={id} onClick={() => toggle(id)}>{label}</button>
          ))}
        </div>
      </section>
    </form>
  );
}
