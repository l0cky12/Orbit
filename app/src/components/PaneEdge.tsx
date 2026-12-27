import { useEffect, useRef, useState } from "react";
import { params } from "../ui/params";
import { useView, view } from "../ui/session";
import { cssVars } from "./Avatar";

type Side = "sidebar" | "details";
type Drag = { id: number; start: number; width: number };

/** Each docked pane can use half the extra width. Leave at least 480px for chat. */
export function usePaneWidths() {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const extra = Math.max(0, Math.floor((width - 1100) / 2));
  const sidebar = useView((v) => v.prefs.sidebarWidth);
  const details = useView((v) => v.prefs.detailsWidth);
  return {
    sidebar: { side: "sidebar", saved: sidebar, initial: 280, max: Math.min(460, 300 + extra) },
    details: { side: "details", saved: details, initial: params.layout === "wide" ? 320 : 300, max: Math.min(520, 320 + extra) },
  } as const;
}

type Edge = { side: Side; saved: number | undefined; initial: number; max: number };
const clamp = (size: number, max: number) => Math.min(max, Math.max(280, Math.round(size)));

export const paneStyle = ({ side, saved, initial, max }: Edge) => cssVars({ [`--${side}-width`]: `${clamp(saved ?? initial, max)}px` });

function clearOnUnmount(edge: HTMLDivElement | null) {
  const pane = edge?.parentElement;
  return () => { pane?.style.removeProperty("--drag-width"); };
}

export function PaneEdge({ side, initial, saved, max }: Edge) {
  const drag = useRef<Drag | null>(null);
  const width = clamp(saved ?? initial, max);
  const sign = side === "sidebar" ? 1 : -1;
  const size = (at: Drag, x: number) => clamp(at.width + sign * (x - at.start), max);
  const save = (value: number) => view.set({ prefs: { ...view.get().prefs, [`${side}Width`]: clamp(value, max) } });

  return (
    <div
      ref={clearOnUnmount}
      role="separator"
      className="pane-edge"
      aria-label={`Resize ${side}`}
      aria-controls={side}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={280}
      aria-valuemax={max}
      aria-valuetext={`${width} pixels`}
      tabIndex={0}
      onDoubleClick={() => save(initial)}
      onKeyDown={(event) => {
        const offset = event.key === "ArrowLeft" ? -10 : event.key === "ArrowRight" ? 10 : 0;
        if (event.key === "Home") save(280);
        else if (event.key === "End") save(max);
        else if (offset) save(width + sign * offset);
        else return;
        event.preventDefault();
      }}
      onPointerDown={({ currentTarget, pointerId, button, clientX }) => {
        if (button !== 0 || drag.current) return;
        currentTarget.setPointerCapture(pointerId);
        drag.current = { id: pointerId, start: clientX, width };
      }}
      onPointerMove={({ currentTarget, pointerId, clientX }) => {
        if (drag.current?.id !== pointerId) return;
        currentTarget.parentElement?.style.setProperty("--drag-width", `${size(drag.current, clientX)}px`);
      }}
      onPointerUp={({ pointerId, clientX }) => {
        if (drag.current?.id === pointerId) save(size(drag.current, clientX));
      }}
      onLostPointerCapture={({ currentTarget, pointerId }) => {
        if (drag.current?.id !== pointerId) return;
        currentTarget.parentElement?.style.removeProperty("--drag-width");
        drag.current = null;
      }}
    />
  );
}
