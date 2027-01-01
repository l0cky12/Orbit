import { useEffect, useRef, useState } from "react";
import { params } from "../ui/params";
import { useView, view } from "../ui/session";
import { cssVars } from "./Avatar";

type Side = "sidebar" | "details";
type Drag = { id: number; start: number; width: number };

// Split the 480px reserved for chat across the two halves of the window.
// Details gets 20px more than the sidebar at the 1100px docking threshold.
const reserve = { sidebar: 250, details: 230 };

export function usePaneWidths() {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const half = Math.floor(Math.max(width, 1100) / 2);
  const sidebar = useView((v) => v.prefs.sidebarWidth);
  const details = useView((v) => v.prefs.detailsWidth);
  return {
    sidebar: { side: "sidebar", saved: sidebar, initial: 228, min: 200, max: Math.min(460, half - reserve.sidebar) },
    details: { side: "details", saved: details, initial: params.layout === "wide" ? 320 : 300, min: 280, max: Math.min(520, half - reserve.details) },
  } as const;
}

type Edge = { side: Side; saved: number | undefined; initial: number; min: number; max: number };
const clamp = (size: number, { min, max }: Pick<Edge, "min" | "max">) => Math.min(max, Math.max(min, Math.round(size)));

export const paneStyle = ({ side, saved, initial, ...limits }: Edge) => ({
  ...cssVars({ [`--${side}-width`]: `${clamp(saved ?? initial, limits)}px` }),
  // CSS constrains the first frame before the resize event and during the width transition.
  maxWidth: `calc(50% - ${reserve[side]}px)`,
});

function clearOnUnmount(edge: HTMLDivElement | null) {
  const pane = edge?.parentElement;
  return () => { pane?.style.removeProperty("--drag-width"); };
}

export function PaneEdge(edge: Edge) {
  const { side, initial, saved, min, max } = edge;
  const drag = useRef<Drag | null>(null);
  const width = clamp(saved ?? initial, edge);
  const sign = side === "sidebar" ? 1 : -1;
  const size = (at: Drag, x: number) => clamp(at.width + sign * (x - at.start), edge);
  const save = (value: number) => view.set({ prefs: { ...view.get().prefs, [`${side}Width`]: clamp(value, edge) } });

  return (
    <div
      ref={clearOnUnmount}
      role="separator"
      className="pane-edge"
      aria-label={`Resize ${side}`}
      aria-controls={side}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={`${width} pixels`}
      tabIndex={0}
      onDoubleClick={() => save(initial)}
      onKeyDown={(event) => {
        const offset = event.key === "ArrowLeft" ? -10 : event.key === "ArrowRight" ? 10 : 0;
        if (event.key === "Home") save(min);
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
