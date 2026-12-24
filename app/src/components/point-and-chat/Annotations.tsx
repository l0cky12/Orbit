import { Fragment, type CSSProperties, type ReactNode } from "react";
import type { Annotation, Color } from "./annotations";
import { boundsOf, nearest, placeNotes, project, type Note, type Point, type Rect, type Size } from "./geometry";
import { MODEL_VIEW, ModelCard } from "./ModelCard";
import { arrowPaths, boxPath, ellipsePath, sketchPath } from "./paths";

const CARD_WIDTH = 288;
const LABEL_WIDTH = 240;
const STAGGER_MS = 110;

const linesOf = (text: string, perLine: number) =>
  text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / perLine)), 0);

/** An estimate, so that every note is placed before the first paint. */
function sizeOf(annotation: Annotation): Size | null {
  switch (annotation.kind) {
    case "card":
      return { width: CARD_WIDTH, height: 28 + linesOf(annotation.title, 32) * 20 + linesOf(annotation.body, 40) * 19 };
    case "model3d": {
      const caption = annotation.caption ? linesOf(annotation.caption, 40) * 19 + 6 : 0;
      return { width: CARD_WIDTH, height: 28 + linesOf(annotation.title, 32) * 20 + MODEL_VIEW.height + caption };
    }
    case "freehand":
      return null;
    default: {
      const { label } = annotation;
      return label ? { width: Math.min(LABEL_WIDTH, 24 + label.length * 7.6), height: 10 + linesOf(label, 28) * 18 } : null;
    }
  }
}

/** What the note of an annotation must stay clear of. The control under a pointer is about the size of a button. */
function targetOf(annotation: Annotation, frame: Rect): Rect {
  if (annotation.kind === "arrow") return { ...project(annotation.from, frame), width: 0, height: 0 };
  const bounds = boundsOf(annotation, frame);
  return annotation.kind === "pointer" ? { x: bounds.x - 44, y: bounds.y - 20, width: 88, height: 40 } : bounds;
}

const colorOf = (annotation: Annotation): Color => (annotation.kind === "model3d" ? "accent" : annotation.color);
const middleOf = ({ x, y, width, height }: Rect): Point => ({ x: x + width / 2, y: y + height / 2 });

function Stroke({ d, head }: { d: string; head?: string }) {
  return ["pac-halo", "pac-line"].map((layer) => (
    <Fragment key={layer}>
      <path className={layer} d={d} pathLength={1} />
      {head && <path className={`${layer} pac-head`} d={head} pathLength={1} />}
    </Fragment>
  ));
}

function Mark({ annotation, frame, note }: { annotation: Annotation; frame: Rect; note: Rect | undefined }): ReactNode {
  const bounds = boundsOf(annotation, frame);
  switch (annotation.kind) {
    case "circle":
      return <Stroke d={ellipsePath(bounds)} />;
    case "box":
      return (
        <>
          <path className="pac-wash" d={boxPath(bounds)} />
          <Stroke d={boxPath(bounds)} />
        </>
      );
    case "arrow": {
      const { shaft, head } = arrowPaths(project(annotation.from, frame), project(annotation.to, frame));
      return <Stroke d={shaft} head={head} />;
    }
    case "freehand":
      return <Stroke d={sketchPath(annotation.points.map((point) => project(point, frame)))} />;
    case "pointer":
      return null;
    case "card":
    case "model3d": {
      if (!note) return null;
      const end = nearest(note, bounds);
      return (
        <>
          <path className="pac-leader" d={`M${bounds.x} ${bounds.y}L${end.x} ${end.y}`} />
          <circle className="pac-dot" cx={bounds.x} cy={bounds.y} r={5} />
        </>
      );
    }
  }
}

function NoteBody({ annotation }: { annotation: Annotation }): ReactNode {
  switch (annotation.kind) {
    case "card":
      return (
        <>
          <h2>{annotation.step !== undefined && <span className="pac-step">{annotation.step}</span>}{annotation.title}</h2>
          <p>{annotation.body}</p>
        </>
      );
    case "model3d":
      return (
        <>
          <h2>{annotation.title}</h2>
          <ModelCard model={annotation} />
        </>
      );
    case "freehand":
      return null;
    default:
      return annotation.label;
  }
}

export interface AnnotationsProps {
  readonly annotations: readonly Annotation[];
  /** Where the picture of the screen is in the viewport. */
  readonly frame: Rect;
  readonly viewport: Size;
  readonly pill: Rect;
}

export function Annotations({ annotations, frame, viewport, pill }: AnnotationsProps) {
  const targets = annotations.map((annotation) => targetOf(annotation, frame));
  const wanted = annotations.map((annotation, i): Note | null => {
    const [size, target] = [sizeOf(annotation), targets[i]];
    return size && target ? { size, target } : null;
  });
  const placed = placeNotes(wanted.filter((note) => note !== null), [pill, ...targets], viewport);
  const notes = wanted.map((note) => (note ? placed.shift() : undefined));

  const styleOf = (i: number) => ({ "--wait": `${i * STAGGER_MS}ms` }) as CSSProperties;
  return (
    <div className="pac-annotations">
      <svg width={viewport.width} height={viewport.height} aria-hidden="true">
        {annotations.map((annotation, i) => (
          <g key={i} data-kind={annotation.kind} data-ink={colorOf(annotation)} style={styleOf(i)}>
            <Mark annotation={annotation} frame={frame} note={notes[i]} />
          </g>
        ))}
      </svg>
      {annotations.map((annotation, i) => {
        const note = notes[i];
        const isCard = annotation.kind === "card" || annotation.kind === "model3d";
        const { x, y } = middleOf(targets[i] ?? frame);
        return (
          <Fragment key={i}>
            {annotation.kind === "pointer" && (
              <div className="pac-pointer" data-ink={annotation.color} style={{ ...styleOf(i), left: x, top: y }} aria-hidden="true">
                <i />
                <svg viewBox="0 0 24 24"><path d="M1 1 21 8.5 12.5 12 9 20.5Z" /></svg>
              </div>
            )}
            {note && (
              <div
                className={isCard ? "pac-card" : "pac-label"}
                data-ink={colorOf(annotation)}
                style={{ ...styleOf(i), left: note.x, top: note.y, ...(isCard ? { width: note.width } : { maxWidth: LABEL_WIDTH }) }}
              >
                <NoteBody annotation={annotation} />
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
