import type { TransferFile } from "../../core/transfer";
import { saveFile } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";
import { Row, Section } from "./setting-rows";
import "./backup.css";

function archive(file: TransferFile) {
  saveFile({ ...file, name: file.name.replace(/\.json$/, "-archive.json") });
}

export function saveTransfer(file: TransferFile) {
  if (!file.warning) return saveFile(file);
  const { parts } = file;
  openDialog({
    className: "dialog-backup",
    title: "This export exceeds import limits",
    body: (
      <div className="backup-page scrolls">
        <p className="backup-note" role="alert">{file.warning}</p>
        {parts && (
          <Section title="Save parts separately">
            <p className="backup-note">Import each part separately. Files marked “Archive only” exceed the import limits.</p>
            {parts.map((part, index) => (
              <Row key={part.name} label={`Part ${index + 1} of ${parts.length}`} note={part.warning}>
                <button className="pill is-quiet" onClick={() => part.warning ? archive(part) : saveFile(part)}>
                  {part.warning ? "Save archive only" : `Save part ${index + 1}`}
                </button>
              </Row>
            ))}
          </Section>
        )}
        <Section title="Full export">
          <Row label="Archive only" note="You cannot reliably import this entire file here.">
            <button className="pill is-quiet" onClick={() => archive(file)}>Save full archive</button>
          </Row>
        </Section>
      </div>
    ),
  });
}
