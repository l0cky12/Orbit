import { useState, type CSSProperties } from "react";
import type { Look, Mood } from "../core/types";
import { params } from "../ui/params";
import { outline, seedOf, shapes } from "./avatar-shapes";

/** Custom properties are not part of React's style type. */
export const cssVars = (vars: Record<`--${string}`, string>): CSSProperties => vars;

const EYES = [-12, 12];

export interface AvatarProps {
  bot: Pick<Look, "shape" | "color" | "photo"> & { id: string; templateId?: string };
  size: string;
  state?: Mood;
  track?: boolean;
  ring?: boolean;
  label?: string;
  /** Stays hidden until a call opens it. */
  mouth?: boolean;
  /** Renders without idle blink or wander animations (for dense historical lists). */
  still?: boolean;
}

export function Avatar({ bot, size, state = "idle", track, ring, label, mouth, still }: AvatarProps) {
  const seed = seedOf(bot.id);
  const [mountedAt] = useState(() => (params.frozen ? 0 : performance.now()));
  const egg = bot.templateId === "dr-eggbot" && bot.shape === "pebble" && bot.color === "amber";
  const d = egg ? "M50 2C74 2 93 38 93 61C93 85 76 98 50 98S7 85 7 61C7 38 26 2 50 2Z" : outline(bot.shape);
  const [ex, ey] = shapes[bot.shape].eyes;
  return (
    <span
      className="avatar"
      data-state={state}
      data-shape={bot.shape}
      data-track={track ? "" : undefined}
      data-plain={bot.color === "white" ? "" : undefined}
      data-still={still ? "" : undefined}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      style={cssVars({
        "--size": size,
        "--tone": `var(--bot-${bot.color})`,
        "--phase": `${-Math.round(mountedAt + seed * 9000)}ms`,
        "--pace": `${(5.2 + seed * 3.4).toFixed(2)}s`,
      })}
    >
      {bot.photo ? <img src={bot.photo} alt="" /> : (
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
          <g transform={egg ? "translate(50 55)" : `translate(${ex} ${ey})`}>
            {egg && (
              <g fill="ivory" stroke="#211e1b" strokeWidth="3.5">
                <path d="M11 -3L7 -6M45 -2h10M89 -3l4 -3" transform="translate(-50)" />
                <circle cx="-19" r="17" />
                <circle cx="19" r="17" />
              </g>
            )}
            <g className="face-gaze" style={egg ? { scale: "0.85" } : undefined}>
              <g className="face-eyes">
                {(egg ? [-21, 21] : EYES).map((x) => (
                  <g className="eye" key={x}>
                    <ellipse cx={x} cy="0" rx="6.3" ry="10" />
                    <circle className="eye-glint" cx={x + 2} cy="-4.5" r="2.2" />
                  </g>
                ))}
              </g>
              <path className="face-lids" d="M-19 -1q7 8 14 0M5 -1q7 8 14 0" />
              <path className="face-smile" d="M-19 4q7 -11 14 0M5 4q7 -11 14 0" />
              {mouth && <ellipse className="face-mouth" cx="0" cy="20" rx="8" ry="6.5" />}
            </g>
          </g>
        </g>
        <g className="avatar-dots">
          <circle cx="17" cy="50" r="11" />
          <circle cx="50" cy="50" r="11" />
          <circle cx="83" cy="50" r="11" />
        </g>
      </svg>
      )}
      <span className="avatar-z" aria-hidden="true">
        <i>z</i>
        <i>z</i>
      </span>
    </span>
  );
}

export function AvatarSheen() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      <defs>
        <radialGradient id="skydocked-sheen" cx="36%" cy="22%" r="85%">
          <stop offset="0" stopColor="#fff" stopOpacity=".2" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".12" />
        </radialGradient>
      </defs>
    </svg>
  );
}

const REACH = 7;

const TRACKED = params.frozen ? "dialog .avatar[data-track]" : ".avatar[data-track]";

export function followPointer({ clientX, clientY }: Pick<PointerEvent, "clientX" | "clientY">) {
  for (const el of document.querySelectorAll<HTMLElement>(TRACKED)) {
    const box = el.getBoundingClientRect();
    const dx = clientX - (box.left + box.width / 2);
    const dy = clientY - (box.top + box.height / 2);
    const reach = REACH * Math.min(1, Math.hypot(dx, dy) / 220);
    const angle = Math.atan2(dy, dx);
    el.style.setProperty("--look-x", `${(Math.cos(angle) * reach).toFixed(1)}px`);
    el.style.setProperty("--look-y", `${(Math.sin(angle) * reach).toFixed(1)}px`);
  }
}
