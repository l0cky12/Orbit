import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../../lib/store";
import { Annotations } from "./AnnotationLayer";
import { boundsOf, contain, dockOf, PILL_WIDTH, type Rect, type Size } from "./geometry";
import type { Overlay } from "./overlay";
import { Pill } from "./Pill";

const PILL_MARGIN = 16;
const FIELD_HEIGHT = 56;
const FOOTER_HEIGHT = 40;
const LETTERS_PER_LINE = 78;

const viewportNow = (): Size => ({ width: innerWidth, height: innerHeight });

function useViewport(): Size {
  const [viewport, setViewport] = useState(viewportNow);
  useEffect(() => {
    const measure = () => setViewport(viewportNow());
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, []);
  return viewport;
}

function pillArea(text: string, dock: "top" | "bottom", viewport: Size): Rect {
  const width = Math.min(PILL_WIDTH, viewport.width - 2 * PILL_MARGIN);
  const reply = Math.min(viewport.height * 0.3, 16 + Math.ceil(text.length / LETTERS_PER_LINE) * 22);
  const height = FIELD_HEIGHT + reply + FOOTER_HEIGHT;
  return { x: (viewport.width - width) / 2, y: dock === "top" ? PILL_MARGIN : viewport.height - PILL_MARGIN - height, width, height };
}

function Screen({ picture, frame }: { picture: HTMLCanvasElement; frame: Rect }) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => holder.current?.replaceChildren(picture), [picture]);
  return <div ref={holder} className="pac-screen" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }} />;
}

export function PointAndChat({ overlay }: { overlay: Overlay }) {
  const state = useStore(overlay, (value) => value);
  const viewport = useViewport();
  const { picture, answer } = state;
  const frame = useMemo(() => picture && contain(picture, viewport), [picture, viewport]);
  const drawings = frame && answer?.annotations.length ? answer.annotations : null;
  const dock = frame && drawings ? dockOf(drawings.map((annotation) => boundsOf(annotation, frame)), viewport) : "top";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) void overlay.dismiss();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [overlay]);

  return (
    <main className="pac">
      {picture && frame && <Screen picture={picture} frame={frame} />}
      {frame && drawings && <Annotations annotations={drawings} frame={frame} viewport={viewport} pill={pillArea(answer?.text ?? "", dock, viewport)} />}
      <Pill state={state} actions={overlay} dock={dock} />
    </main>
  );
}
