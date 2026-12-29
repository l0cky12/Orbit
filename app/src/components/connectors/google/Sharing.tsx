import type { GoogleRecipient, GoogleSharing } from "../../../core/google/types";
import { openDialog, toast } from "../../../ui/overlay-state";
import { troubleOf } from "../../../native/bridge";
import { SubmitForm } from "../../dialogs/form";
import { Row } from "../../dialogs/setting-rows";
import { allowSharing, stopSharing } from "./state";

const PRIVACY_URL = "https://www.skydocked.com/privacy#sharing";

const askToStop = ({ id, label }: GoogleRecipient) =>
  openDialog({
    className: "dialog-small dialog-google-sharing",
    title: `Stop sharing Google data with ${label}?`,
    body: (
      <SubmitForm confirm="Stop sharing" busyLabel="Stopping..." troubleClass="connector-trouble" danger submit={() => stopSharing(id)}>
        <p>Skydocked will stop sending Google data to {label} for chats and routines. Your Google accounts stay connected. This won’t delete past requests or saved chats.</p>
      </SubmitForm>
    ),
  });

function RecipientRow({ recipient, chosen }: { recipient: GoogleRecipient; chosen: boolean }) {
  const { id, label, allowed } = recipient;
  return (
    <Row label={label} note={allowed ? "May receive data from every Google app and account you connect." : "Google data is off for chats and routines."}>
      {chosen && <span className="connector-badge" data-sharing-chosen>Default provider</span>}
      <span className="connector-badge" data-sharing-state={allowed ? "allowed" : "off"}>{allowed ? "Sharing" : "Not sharing"}</span>
      {allowed ? (
        <button className="pill is-quiet" data-google-sharing-stop={id} aria-label={`Stop sharing Google data with ${label}`} onClick={() => askToStop(recipient)}>
          Stop sharing
        </button>
      ) : (
        <button className="pill is-quiet" data-google-sharing-allow={id} aria-label={`Allow sharing Google data with ${label}`} onClick={() => void allowSharing(recipient).catch(error => toast(troubleOf(error)))}>
          Allow
        </button>
      )}
    </Row>
  );
}

export function GoogleSharingCard({ sharing, trouble }: { sharing: GoogleSharing | null; trouble: string | null }) {
  return (
    <div className="setting-card google-sharing" data-google-sharing>
      <Row label="AI access to Google data" note="By default, the AI provider you use for a chat or routine can receive data from all connected Google accounts, including past results. Stop sharing with any provider below. Only allow providers that rule out training shared models on your data.">
        <a className="pill is-quiet" href={PRIVACY_URL} target="_blank" rel="noreferrer noopener">Privacy</a>
      </Row>
      {trouble && <p className="connector-trouble google-login" role="alert">Skydocked could not check who may receive your Google data. Check again before using Google. {trouble}</p>}
      {sharing?.recipients.map((recipient) => (
        <RecipientRow key={recipient.id} recipient={recipient} chosen={recipient.id === sharing.defaultId} />
      ))}
      {sharing?.recipients.length === 0 && <p className="connector-note google-login">No AI provider is set up yet.</p>}
    </div>
  );
}
