import calendar from "../../../assets/google/calendar.svg?raw";
import docs from "../../../assets/google/docs.svg?raw";
import gmail from "../../../assets/google/gmail.svg?raw";
import sheets from "../../../assets/google/sheets.svg?raw";
import sites from "../../../assets/google/sites.svg?raw";
import type { GoogleAccount, GoogleLogin, GoogleOverview, GoogleService, GoogleServiceId } from "../../../core/google/types";
import { closeDialog } from "../../../ui/overlay-state";
import { ask } from "../../dialogs/form";
import { Row, Section } from "../../dialogs/setting-rows";
import "./google.css";
import { cancelSignIn, changeGoogle, signIn } from "./state";

export const LOGOS: Readonly<Record<GoogleServiceId, string>> = { gmail, calendar, sheets, docs, sites };

const confirmRemove = ({ id, label }: GoogleService, account: GoogleAccount) =>
  ask({
    title: `Remove from ${label}?`,
    text: `Bots can no longer use ${account.email} here. Its other Google services keep working. If this is its last one, Orbit also deletes the sign-in and tells Google to end it.`,
    confirm: "Remove",
    danger: true,
    onSubmit: () => {
      closeDialog();
      void changeGoogle((client) => client.remove(id, account.id));
    },
  });

function Connecting({ login }: { login: GoogleLogin }) {
  const isGmail = login.service === "gmail";
  return (
    <>
      {isGmail && <span className="connector-badge" data-account-state="connecting">Connecting...</span>}
      {login.url && (
        <a className="pill is-quiet" href={login.url} target="_blank" rel="noreferrer">
          {isGmail ? "Open the page" : "Open again"}
        </a>
      )}
      <button className="pill is-quiet" data-google-cancel onClick={() => void cancelSignIn(login)}>
        Cancel
      </button>
    </>
  );
}

function AccountRow({ service, account, login }: { service: GoogleService; account: GoogleAccount; login: GoogleLogin | null }) {
  const { id, email, problem } = account;
  const isGmail = service.id === "gmail";
  const isDefault = isGmail && service.accounts[0]?.id === id;
  const pending = login?.state === "pending";
  const label = isDefault ? `${email} · Default` : email;
  if (pending && isGmail && login.service === "gmail" && login.account === id) {
    return <Row label={label}><Connecting login={login} /></Row>;
  }
  return (
    <Row label={label} note={problem}>
      {isGmail && !problem && <span className="connector-badge" data-account-state="connected">Connected</span>}
      {problem && (
        <button className="pill is-quiet google-reconnect" data-google-reconnect={id} aria-label={`Reconnect ${email} to ${service.label}`} disabled={pending} onClick={() => signIn(service.id, id)}>
          Reconnect
        </button>
      )}
      {isGmail && !isDefault && (
        <button className="pill is-quiet" data-google-default={id} aria-label={`Make ${email} the default Gmail account`} onClick={() => void changeGoogle((client) => client.setGmailDefault(id))}>
          Make default
        </button>
      )}
      <button className={isGmail ? "pill is-danger" : "pill is-quiet"} data-google-remove={id} aria-label={`Remove ${email} from ${service.label}`} onClick={() => confirmRemove(service, account)}>
        Remove
      </button>
    </Row>
  );
}

function ServiceCard({ service, login, configured }: { service: GoogleService; login: GoogleLogin | null; configured: boolean }) {
  const { id, label, description, accounts } = service;
  const isGmail = id === "gmail";
  const pending = login?.state === "pending";
  const current = login?.service === id ? login : null;
  const reconnecting = isGmail && accounts.some((account) => account.id === current?.account);
  return (
    <div className={`setting-card google-service${isGmail ? " connector-accounts" : ""}`} data-google-service={id}>
      <Row label={label} note={description} lead={<i className="app-tile" aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />}>
        {accounts.length === 0 && !(isGmail && current?.state === "pending") && (
          <button className={isGmail ? "pill is-solid" : "pill is-quiet"} data-google-connect={id} aria-label={`Connect ${label}`} disabled={!configured || pending} onClick={() => signIn(id)}>
            Connect
          </button>
        )}
      </Row>
      {accounts.map((account) => (
        <AccountRow key={account.id} service={service} account={account} login={login} />
      ))}
      {current?.state === "failed" && <p className="connector-trouble google-login" role="alert">{current.error}</p>}
      {current?.state === "pending" && !reconnecting && (
        <Row label="Finish signing in with Google in your browser">
          <Connecting login={current} />
        </Row>
      )}
      {accounts.length > 0 && (
        <button className="google-add" data-google-add={id} disabled={pending} aria-label={`Add another account to ${label}`} onClick={() => signIn(id)}>
          + Add another account
        </button>
      )}
    </div>
  );
}

export const GoogleServices = ({ overview: { configured, services, login } }: { overview: GoogleOverview }) => (
  <>
    {!configured && <p className="connector-note">Google is not set up on this computer yet. The person who runs agentd adds the OAuth client once, as docs/connectors.md describes.</p>}
    {configured && services.some((service) => service.configured === false) && <p className="connector-note">This build includes Gmail. Other Google services need a separate Google setup.</p>}
    {services.map((service) => (
      <ServiceCard key={service.id} service={service} login={login} configured={service.configured ?? configured} />
    ))}
  </>
);

export const GoogleTrouble = ({ trouble }: { trouble: string }) => (
  <Section title="Google">
    <p className="connector-trouble google-login" role="alert">{trouble}</p>
  </Section>
);
