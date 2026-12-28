import type { GoogleRecipient, GoogleServiceId, GoogleSharing } from "../../../core/google/types";
import { openDialog, toast, topDialog } from "../../../ui/overlay-state";
import { troubleOf } from "../../../native/bridge";
import { SubmitForm } from "../../dialogs/form";
import { Row } from "../../dialogs/setting-rows";
import { allowSharing, chosenRecipient, readSharing, signIn, stopSharing, useGoogle } from "./state";

const PRIVACY_URL = "https://www.skydocked.com/privacy#sharing";

type Recipient = Pick<GoogleRecipient, "id" | "label">;

const PrivacyLink = () => (
  <a href={PRIVACY_URL} target="_blank" rel="noreferrer noopener">How sharing works</a>
);

function Consent({ recipient: { id, label }, intro, confirm, then }: { recipient: Recipient; intro: string; confirm: string; then?: (() => void) | undefined }) {
  return (
    <SubmitForm
      confirm={confirm}
      busyLabel="Saving..."
      troubleClass="connector-trouble"
      submit={async () => {
        const dialog = topDialog();
        const active = () => dialog?.open === true && topDialog() === dialog;
        await allowSharing({ id, label }, { requireDefault: !!then, active });
        if (active()) then?.();
      }}
    >
      <p data-sharing-consent={id}>{intro}</p>
      <ul className="google-sharing-terms scrolls">
        <li><b>What {label} can receive</b>Your account email addresses and contacts, mail and drafts, documents, spreadsheets, presentations and files, and calendar event and task details.</li>
        <li><b>Which accounts</b>All built-in Google apps and accounts in this workspace, including ones you add later.</li>
        <li><b>What it is for</b>To answer questions and run routines, Skydocked may send past chat results and new data, even while you’re away.</li>
        <li><b>Training</b>Only allow providers whose terms and settings rule out training shared models on your Google data.</li>
        <li><b>Your control</b>Stop sharing in Settings &gt; Permissions. Each provider needs separate permission.</li>
      </ul>
      <p><PrivacyLink /></p>
    </SubmitForm>
  );
}

export const askToShare = (recipient: Recipient, then?: () => void) =>
  openDialog({
    className: "dialog-small dialog-google-sharing",
    title: `Share Google data with ${recipient.label}?`,
    body: (
      <Consent
        recipient={recipient}
        intro={`Sharing is separate from Google sign-in. Allow saves permission immediately${then ? ", even if you cancel sign-in later" : ""}. To leave sharing off, cancel before choosing Allow.`}
        confirm={then ? `Allow ${recipient.label} and continue to Google` : `Allow sharing with ${recipient.label}`}
        then={then}
      />
    ),
  });

const askToStop = ({ id, label }: Recipient) =>
  openDialog({
    className: "dialog-small dialog-google-sharing",
    title: `Stop sharing Google data with ${label}?`,
    body: (
      <SubmitForm confirm="Stop sharing" busyLabel="Stopping..." troubleClass="connector-trouble" danger submit={() => stopSharing(id)}>
        <p>Skydocked will stop sending Google data to {label} for chats and routines. Your Google accounts stay connected. This won’t delete past requests or saved chats.</p>
      </SubmitForm>
    ),
  });

let checking = false;
/**
 * Every way into Google sign-in (one app, another account, a reconnect) comes through here.
 * Someone who already approved the chosen AI provider is not asked again.
 * Anything unclear (agentd cannot answer, no provider chosen) stops the sign-in and shares nothing.
 */
export async function connectGoogle(target: GoogleServiceId, account?: string): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    const recipient = chosenRecipient(await readSharing());
    if (!recipient) toast("Choose an AI provider before connecting Google. Nothing was connected.");
    else if (recipient.allowed) signIn(target, account);
    else askToShare(recipient, () => signIn(target, account));
  } catch (error) {
    toast(`Google was not connected, because Skydocked could not check who may receive your Google data. ${troubleOf(error)}`);
  } finally {
    checking = false;
  }
}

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
        <button className="pill is-quiet" data-google-sharing-allow={id} aria-label={`Allow sharing Google data with ${label}`} onClick={() => askToShare(recipient)}>
          Allow...
        </button>
      )}
    </Row>
  );
}

export function GoogleSharingSettings() {
  const { sharing, sharingTrouble } = useGoogle();
  return <GoogleSharingCard sharing={sharing} trouble={sharingTrouble} />;
}

export function GoogleSharingCard({ sharing, trouble }: { sharing: GoogleSharing | null; trouble: string | null }) {
  return (
    <div className="setting-card google-sharing" data-google-sharing>
      <Row label="AI access to Google data" note="Separate from signing in to Google. An AI provider receives nothing from your Google accounts until you allow it here.">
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
