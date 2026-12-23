import type { FileRef, Scene } from "../../core/types";
import { openDialog } from "../../ui/overlay-state";
import { Picture } from "../Picture";

/** What a file, a picture and a Library entry have in common. */
export type OpenableFile = Pick<FileRef, "name"> & { type?: string; size?: string; group?: string; scene?: Scene };

/** The lengths of the grey lines that stand for text, in percent. */
const LINES = Array.from({ length: 13 }, (_, i) => (i % 5 === 0 ? 46 : 78 + ((i * 7) % 20)));

const Paper = () => (
  <div className="paper">
    {LINES.map((width, i) => (
      <i key={i} style={{ width: `${width}%` }} />
    ))}
    <p>Fictional file. There is no content behind this preview.</p>
  </div>
);

export const openFile = ({ name, type, size, group, scene }: OpenableFile) =>
  openDialog({
    className: "dialog-file",
    label: name,
    body: (
      <>
        <header className="file-head">
          <b>{name}</b>
          <small>{[type, size, group].filter(Boolean).join(" · ")}</small>
        </header>
        <div className="file-view">{scene ? <Picture scene={scene} /> : <Paper />}</div>
      </>
    ),
  });
