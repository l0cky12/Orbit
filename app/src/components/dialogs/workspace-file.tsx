import { useEffect, useState } from "react";
import { nameIn } from "../../core/library/rows";
import type { FilePreview as Previewed, WorkspaceItem } from "../../core/library/types";
import { troubleOf } from "../../native/bridge";
import { library } from "../../ui/library";
import { openDialog, toast } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { documentPreview, isDocument, type DocumentPreview } from "../details/document-preview";
import { FilePreview } from "./FilePreview";
import { ask } from "./form";

export const saveToDownloads = ({ path }: WorkspaceItem) =>
  library.save(path).then(
    (saved) => toast(`Saved ${nameIn(saved)} to your Downloads folder`),
    (error: unknown) => toast(troubleOf(error)),
  );

export const askDelete = ({ path, name }: WorkspaceItem) =>
  ask({
    title: "Delete this file?",
    text: `${path} will be deleted from the workspace for every Bot. You cannot undo this.`,
    confirm: "Delete",
    danger: true,
    onSubmit: () =>
      void library.remove(path).then(
        () => toast(`Deleted ${name}`),
        (error: unknown) => toast(troubleOf(error)),
      ),
  });

function Body({ item }: { item: WorkspaceItem }) {
  const [doc, setDoc] = useState<DocumentPreview | null>(null);
  const [shown, setShown] = useState<Previewed | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const original = () => library.preview(item.path).then(setShown, (error: unknown) => setTrouble(troubleOf(error)));
    if (isDocument(item.path)) {
      void documentPreview(item.path).then((result) => {
        if (result.kind === "excerpt" && !result.text) return original();
        setDoc(result);
      }, original);
    } else void original();
  }, [item.path]);
  const save = async () => {
    setSaving(true);
    await saveToDownloads(item);
    setSaving(false);
  };
  return (
    <>
      <header className="file-head has-action">
        <div>
          <b>{item.name}</b>
          <small>{[item.path, item.size].join(" · ")}</small>
        </div>
        <button className="pill" data-action="save-file" disabled={saving} onClick={() => void save()}>
          <Icon name="download" size={16} />
          Save to Downloads
        </button>
      </header>
      <div className="file-view">
        {trouble && <p className="file-note" role="alert">{trouble}</p>}
        {doc?.kind === "page" && <img className="file-image" src={doc.src} alt={`First page of ${item.name}`} />}
        {doc?.kind === "excerpt" && <><p className="file-note">Text preview · Save the file for the original layout and complete contents.</p><pre className="file-text">{doc.text}</pre></>}
        {shown && <FilePreview {...shown} />}
        {!doc && !shown && !trouble && <p className="file-note" role="status">Opening the file…</p>}
      </div>
    </>
  );
}

export const openWorkspaceFile = (item: WorkspaceItem) =>
  openDialog({ className: "dialog-file", label: item.name, body: <Body item={item} /> });
