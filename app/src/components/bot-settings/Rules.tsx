import { useLayoutEffect, useRef, useState } from "react";
import { addRule, editRule, instructionsOf, removeRule, roomFor, rulesOf, type Rule } from "../../core/rules";
import { INSTRUCTIONS_LIMIT } from "../../core/types";
import { Icon } from "../Icon";
import { GrowingArea } from "./GrowingText";
import { useAutosave } from "./use-autosave";

export function Rules({ instructions, save }: { instructions: string; save: (instructions: string) => void }) {
  const [rules, setRules] = useState<readonly Rule[]>(() => rulesOf(instructions));
  const section = useRef<HTMLElement>(null);
  const goTo = useRef<{ readonly id: number | undefined; readonly caret?: number } | null>(null);
  const { queue, flush } = useAutosave(instructions, save, (text) => setRules(rulesOf(text)));
  const change = (next: readonly Rule[], to: typeof goTo.current = null) => {
    goTo.current = to;
    setRules(next);
    queue(instructionsOf(next));
  };
  useLayoutEffect(() => {
    const to = goTo.current;
    if (!to) return;
    goTo.current = null;
    const field = section.current?.querySelector<HTMLTextAreaElement>(`[data-rule="${to.id}"]`);
    if (!field) return section.current?.querySelector<HTMLElement>(".bot-add-rule")?.focus();
    field.focus();
    const caret = to.caret ?? field.value.length;
    field.setSelectionRange(caret, caret);
  }, [rules]);

  const type = ({ id, text }: Rule, value: string, caret: number) => {
    if (value === "\n" && !text) return;
    const next = editRule(rules, id, value);
    const last = next[next.findIndex((rule) => rule.id === id) + next.length - rules.length]!;
    if (last.id === id) return change(next);
    change(next, { id: last.id, caret: Math.max(0, last.text.length - (value.length - caret)) });
  };
  const remove = (id: number, goBack = false) => {
    const at = rules.findIndex((rule) => rule.id === id);
    const next = removeRule(rules, id);
    const above = goBack && at > 0;
    change(next, { id: next[above ? at - 1 : Math.min(at, next.length - 1)]?.id, ...(goBack && !above && { caret: 0 }) });
  };
  const add = () => {
    const last = rules.at(-1);
    if (last && !last.text) return section.current?.querySelector<HTMLElement>(`[data-rule="${last.id}"]`)?.focus();
    const next = addRule(rules);
    change(next, { id: next.at(-1)?.id });
  };

  const oneMore = addRule(rules);
  const isFull = roomFor(oneMore, oneMore.at(-1)!.id, INSTRUCTIONS_LIMIT) === 0;
  return (
    <section ref={section} aria-label="Rules" onBlur={flush}>
      <h3>Rules</h3>
      <div className="bot-rules">
        {rules.map((rule, index) => (
          <div className="bot-rule" key={rule.id}>
            <GrowingArea
              aria-label={`Rule ${index + 1}`} data-rule={rule.id} placeholder="Write a rule" value={rule.text} maxLength={roomFor(rules, rule.id, INSTRUCTIONS_LIMIT)}
              onChange={({ target }) => type(rule, target.value, target.selectionStart)}
              onKeyDown={(event) => {
                if (event.key !== "Backspace" || rule.text) return;
                event.preventDefault();
                // A held key that empties a rule must not go on into the next one.
                if (!event.repeat) remove(rule.id, true);
              }}
            />
            <button type="button" aria-label={`Remove rule ${index + 1}`} title="Remove" onClick={() => remove(rule.id)}><Icon name="close" size={14} /></button>
          </div>
        ))}
        <button type="button" className="bot-add-rule" disabled={isFull} onClick={add}><Icon name="plus" size={16} />Add a rule</button>
        {isFull && <p role="status">{`Rules can hold ${INSTRUCTIONS_LIMIT.toLocaleString("en-US")} characters. Shorten one to add more.`}</p>}
      </div>
    </section>
  );
}
