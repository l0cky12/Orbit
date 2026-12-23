import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { COLORS, SHAPES, type Look } from "../../core/types";
import { Avatar, cssVars } from "../Avatar";
import { shapes } from "../avatar-shapes";

export type Face = Pick<Look, "shape" | "color">;

/** A look that is being chosen. `choices` counts the choices, so that the face can react to each one. */
export function useDraftLook(first: Face) {
  const [draft, setDraft] = useState({ look: first, choices: 0 });
  const choose = (change: Partial<Face>) => setDraft(({ look, choices }) => ({ look: { ...look, ...change }, choices: choices + 1 }));
  return { ...draft, choose };
}

export function DraftFace({ id, look, choices }: { id: string; look: Face; choices: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (choices) ref.current?.querySelector(".avatar")?.classList.add("is-happy");
  }, [choices]);
  return (
    <div className="create-face" ref={ref}>
      {/* A new avatar for each choice, because the hop has to start again. */}
      <Avatar key={choices} bot={{ id, ...look }} size="84px" track />
    </div>
  );
}

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

function moveChoice(event: KeyboardEvent<HTMLElement>) {
  const step = STEPS[event.key];
  if (!step) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = radios.at((radios.findIndex((radio) => radio === event.target) + step) % radios.length);
  next?.focus();
  next?.click();
  event.preventDefault();
}

export const LookPicker = ({ look, onChoose }: { look: Face; onChoose: (change: Partial<Face>) => void }) => (
  <div className="shape-panel">
    <div className="shape-grid" role="radiogroup" aria-label="Shape" onKeyDown={moveChoice}>
      {SHAPES.map((shape) => (
        <button
          key={shape}
          type="button"
          role="radio"
          className="avatar-host"
          data-shape={shape}
          aria-checked={shape === look.shape}
          aria-label={shapes[shape].label}
          onClick={() => onChoose({ shape })}
        >
          <Avatar bot={{ id: `pick-${shape}`, shape, color: look.color }} size="36px" ring />
        </button>
      ))}
    </div>
    <div className="swatches" role="radiogroup" aria-label="Colour" onKeyDown={moveChoice}>
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          data-color={color}
          aria-checked={color === look.color}
          aria-label={color}
          style={cssVars({ "--tone": `var(--bot-${color})` })}
          onClick={() => onChoose({ color })}
        />
      ))}
    </div>
  </div>
);
