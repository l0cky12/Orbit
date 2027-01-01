import { useEffect, useState } from "react";
import { useBodyAttr } from "../../lib/body-attr";
import { isImage, labelOf, type SentFile } from "../../core/attachments/files";
import { selection } from "../../core/attachments/office";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import type { PendingFile as Pending, OfficeFile, SavedFile } from "../../core/attachments/pending";
import { sizeText } from "../../core/library/rows";
import { Icon } from "../Icon";
import { attachFiles, loadImage, PICKER_ID, removeFile, selectOffice } from "./attachments";

const FileTile = ({ file }: { file: Pick<SentFile, "name" | "type" | "size"> }) => (
  <span className="attached-file" title={file.name}>
    <Icon name="page" size={20} />
    <span>
      <b>{file.name}</b>
      <small>{labelOf(file)}</small>
    </span>
  </span>
);

function PendingFile({ saved }: { saved: SavedFile }) {
  const file = { ...saved.file, path: saved.path, size: sizeText(saved.file.size) };
  return isImage(file.type) ? <AttachedImage file={file} /> : <FileTile file={file} />;
}

function OfficePreview({ botId, saved }: { botId: string; saved: OfficeFile }) {
  const { office } = saved;
  const [selected, setSelected] = useState(office.selected);
  const [query, setQuery] = useState("");
  const text = selection({ ...office, selected });
  return (
    <>
      <header className="file-head has-action">
        <div><b>{saved.file.name}</b><small>Local preview · Revision {office.hash.slice(0, 16)}</small></div>
        <button className="pill" onClick={() => { selectOffice(botId, saved, selected); closeDialog(); }}>
          Apply selection ({selected.length})
        </button>
      </header>
      <div className="office-preview">
        <p>To check a citation, reopen this file, match the revision and search for its location.</p>
        <input type="search" placeholder="Find a location or text" aria-label="Find a location or text" value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="office-rows">
          {office.rows.map(({ location, text }, i) =>
            (location + " " + text).toLowerCase().includes(query.toLowerCase()) && (
              <label key={i}>
                <input type="checkbox" checked={selected.includes(i)} onChange={({ target }) =>
                  setSelected(target.checked ? [...selected, i] : selected.filter((index) => index !== i))} />
                <span><b>{location}</b>{"\n"}{text}</span>
              </label>
            ))}
          {!office.rows.length && <p>No supported text found.</p>}
        </div>
        <details><summary>Skipped content and limitations</summary>{office.skipped.map((note) => <p key={note}>{note}</p>)}</details>
        <b>Included in your message on Send</b>
        <pre className="file-text">{text || "Nothing selected. The original file stays on this device."}</pre>
      </div>
    </>
  );
}

export function PendingFiles({ botId, files }: { botId: string; files: readonly Pending[] }) {
  useBodyAttr("data-pending-files", files.length > 0);
  return (
    <>
      {files.length > 0 && (
        <ul className="pending-files" aria-label="Files to send">
          {files.map((saved) => (
            <li key={saved.path}>
              {"office" in saved ? (
                <button type="button" className="office-open" onClick={() => openDialog({
                  className: "dialog-file", label: saved.file.name, body: <OfficePreview botId={botId} saved={saved} />,
                })}>
                  <span>{saved.file.name}</span>
                  <small>Review text · {saved.office.selected.length} of {saved.office.rows.length} selected</small>
                </button>
              ) : <PendingFile saved={saved} />}
              <button type="button" aria-label={`Remove ${saved.file.name}`} onClick={() => removeFile(botId, saved)}>
                <Icon name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(["files", "excerpts"] as const).map((mode) => (
        <input
          key={mode} id={PICKER_ID[mode]} type="file" multiple hidden
          accept={mode === "excerpts" ? ".docx,.xlsx,.pptx" : undefined}
          onChange={({ currentTarget }) => {
            void attachFiles(botId, [...(currentTarget.files ?? [])], mode === "files" ? "picker" : mode);
            currentTarget.value = "";
          }}
        />
      ))}
    </>
  );
}

function AttachedImage({ file }: { file: SentFile }) {
  const [address, setAddress] = useState<string | null>();
  useEffect(() => {
    let isCurrent = true;
    loadImage(file).catch(() => null).then((found) => {
      if (isCurrent) setAddress(found);
    });
    return () => {
      isCurrent = false;
    };
  }, [file.path]);
  if (address === null) return <FileTile file={file} />;
  return address ? <img className="attached-image" src={address} alt={file.name} title={file.name} /> : <span className="attached-image" />;
}

export function SentFiles({ files }: { files: readonly SentFile[] }) {
  const images = files.filter(({ type }) => isImage(type));
  const others = files.filter(({ type }) => !isImage(type));
  return (
    <>
      {images.length > 0 && <div className="sent-files">{images.map((file) => <AttachedImage file={file} key={file.path} />)}</div>}
      {others.length > 0 && <div className="sent-files">{others.map((file) => <FileTile file={file} key={file.path} />)}</div>}
    </>
  );
}
