import { useEffect, useState } from "react";
import { dataUrl, isImage, labelOf, type CheckedFile, type SentFile } from "../../core/attachments/files";
import type { SavedFile } from "../../core/attachments/pending";
import { sizeText } from "../../core/library/rows";
import { Icon } from "../Icon";
import { attachFiles, loadImage, PICKER_ID, removeFile } from "./attachments";

const FileTile = ({ file }: { file: Pick<SentFile, "name" | "type" | "size"> }) => (
  <span className="attached-file" title={file.name}>
    <Icon name="page" size={20} />
    <span>
      <b>{file.name}</b>
      <small>{labelOf(file)}</small>
    </span>
  </span>
);

const PendingFile = ({ file }: { file: CheckedFile }) =>
  isImage(file.type)
    ? <img className="attached-image" src={dataUrl(file.type, file.data)} alt={file.name} title={file.name} />
    : <FileTile file={{ ...file, size: sizeText(file.size) }} />;

export function PendingFiles({ botId, files }: { botId: string; files: readonly SavedFile[] }) {
  return (
    <>
      {files.length > 0 && (
        <ul className="pending-files" aria-label="Files to send">
          {files.map((saved) => (
            <li key={saved.path}>
              <PendingFile file={saved.file} />
              <button type="button" aria-label={`Remove ${saved.file.name}`} onClick={() => removeFile(botId, saved)}>
                <Icon name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        id={PICKER_ID} type="file" multiple hidden
        onChange={({ currentTarget }) => {
          void attachFiles(botId, [...(currentTarget.files ?? [])]);
          currentTarget.value = "";
        }}
      />
    </>
  );
}

function SentImage({ file }: { file: SentFile }) {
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
      {images.length > 0 && <div className="sent-files">{images.map((file) => <SentImage file={file} key={file.path} />)}</div>}
      {others.length > 0 && <div className="sent-files">{others.map((file) => <FileTile file={file} key={file.path} />)}</div>}
    </>
  );
}
