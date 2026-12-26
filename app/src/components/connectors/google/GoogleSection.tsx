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
import { changeGoogle } from "./state";

export const LOGOS: Readonly<Record<GoogleServiceId, string>> = { gmail, calendar, sheets, docs, sites };

const signIn = (service: GoogleServiceId, account?: string) => void changeGoogle((client) => client.startLogin(service, account));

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

function AccountRow({ service, account }: { service: GoogleService; account: GoogleAccount }) {
  const { id, email, problem } = account;
  return (
    <Row label={email} note={problem}>
      {problem && (
        <button className="pill is-quiet google-reconnect" data-google-reconnect={id} aria-label={`Reconnect ${email} to ${service.label}`} onClick={() => signIn(service.id, id)}>
          Reconnect
        </button>
      )}
      <button className="pill is-quiet" data-google-remove={id} aria-label={`Remove ${email} from ${service.label}`} onClick={() => confirmRemove(service, account)}>
        Remove
      </button>
    </Row>
  );
}

const LoginRow = ({ login }: { login: GoogleLogin }) =>
  login.state === "failed" ? (
    <p className="connector-trouble google-login" role="alert">{login.error}</p>
  ) : (
    <Row label="Finish signing in with Google in your browser">
      {login.url && (
        <a className="pill is-quiet" href={login.url} target="_blank" rel="noreferrer">
          Open again
        </a>
      )}
      <button className="pill is-quiet" data-google-cancel onClick={() => void changeGoogle((client) => client.cancelLogin())}>
        Cancel
      </button>
    </Row>
  );

function ServiceCard({ service, login, configured }: { service: GoogleService; login: GoogleLogin | null; configured: boolean }) {
  const { id, label, description, accounts } = service;
  return (
    <div className="setting-card google-service" data-google-service={id}>
      <Row label={label} note={description} lead={<i className="app-tile" aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />}>
        {accounts.length === 0 && (
          <button className="pill is-quiet" data-google-connect={id} aria-label={`Connect ${label}`} disabled={!configured} onClick={() => signIn(id)}>
            Connect
          </button>
        )}
      </Row>
      {accounts.map((account) => (
        <AccountRow key={account.id} service={service} account={account} />
      ))}
      {login?.service === id && <LoginRow login={login} />}
      {accounts.length > 0 && (
        <button className="google-add" data-google-add={id} aria-label={`Add another account to ${label}`} onClick={() => signIn(id)}>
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
