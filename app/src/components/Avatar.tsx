import { useState, type CSSProperties } from "react";
import type { Look, Mood } from "../core/types";
import { params } from "../ui/params";
import { outline, seedOf, shapes } from "./avatar-shapes";

/** Custom properties are not part of React's style type. */
export const cssVars = (vars: Record<`--${string}`, string>): CSSProperties => vars;

const EYES = [-12, 12];

export interface AvatarProps {
  bot: Pick<Look, "shape" | "color"> & { id: string };
  /** A CSS length. */
  size: string;
  state?: Mood;
  /** The eyes follow the pointer. */
  track?: boolean;
  ring?: boolean;
  /** The accessible name. Leave it out where the Bot's name stands next to the avatar. */
  label?: string;
}

export function Avatar({ bot, size, state = "idle", track, ring, label }: AvatarProps) {
  const seed = seedOf(bot.id);
  /* Fixed when the avatar appears. A later change would make the idle animation jump. */
  const [elapsed] = useState(() => (params.frozen ? 0 : performance.now()));
  const d = outline(bot.shape);
  const [ex, ey] = shapes[bot.shape].eyes;
  return (
    <span
      className="avatar"
      data-state={state}
      data-shape={bot.shape}
      data-track={track ? "" : undefined}
      data-plain={bot.color === "white" ? "" : undefined}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      style={cssVars({
        "--size": size,
        "--tone": `var(--bot-${bot.color})`,
        "--phase": `${-Math.round(elapsed + seed * 9000)}ms`,
        "--pace": `${(5.2 + seed * 3.4).toFixed(2)}s`,
      })}
    >
      <svg viewBox="0 0 100 100">
        <g className="avatar-body">
          {ring && (
            <>
              <path className="avatar-ring" d={d} />
              <path className="avatar-ring is-gap" d={d} />
            </>
          )}
          <g className="avatar-shell">
            <path className="avatar-shape" d={d} />
            <path className="avatar-sheen" d={d} />
          </g>
          <g transform={`translate(${ex} ${ey})`}>
            <g className="face-gaze">
              <g className="face-eyes">
                {EYES.map((x) => (
                  <g className="eye" key={x}>
                    <ellipse cx={x} cy="0" rx="6.3" ry="10" />
                    <circle className="eye-glint" cx={x + 2} cy="-4.5" r="2.2" />
                  </g>
                ))}
              </g>
              <path className="face-lids" d="M-19 -1q7 8 14 0M5 -1q7 8 14 0" />
              <path className="face-smile" d="M-19 4q7 -11 14 0M5 4q7 -11 14 0" />
            </g>
          </g>
        </g>
        <g className="avatar-dots">
          <circle cx="17" cy="50" r="11" />
          <circle cx="50" cy="50" r="11" />
          <circle cx="83" cy="50" r="11" />
        </g>
      </svg>
      <span className="avatar-z" aria-hidden="true">
        <i>z</i>
        <i>z</i>
      </span>
    </span>
  );
}

/** The gradient that every avatar refers to by id. It has to be in the page once. */
export function AvatarSheen() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      <defs>
        <radialGradient id="orbit-sheen" cx="36%" cy="22%" r="85%">
          <stop offset="0" stopColor="#fff" stopOpacity=".2" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".12" />
        </radialGradient>
      </defs>
    </svg>
  );
}

const REACH = 7;

/* A frozen page stays still, except for the face in a dialog. The prototype is captured that way. */
const TRACKING = params.frozen ? "dialog .avatar[data-track]" : ".avatar[data-track]";

/** Turns the eyes of tracking avatars towards the pointer. It writes styles directly, so moving the mouse renders nothing. */
export function followPointer({ clientX, clientY }: PointerEvent) {
  for (const el of document.querySelectorAll<HTMLElement>(TRACKING)) {
    const box = el.getBoundingClientRect();
    const dx = clientX - (box.left + box.width / 2);
    const dy = clientY - (box.top + box.height / 2);
    const reach = REACH * Math.min(1, Math.hypot(dx, dy) / 220);
    const angle = Math.atan2(dy, dx);
    el.style.setProperty("--look-x", `${(Math.cos(angle) * reach).toFixed(1)}px`);
    el.style.setProperty("--look-y", `${(Math.sin(angle) * reach).toFixed(1)}px`);
  }
}
