import { useId, useLayoutEffect, useRef, useState } from "react";
import calendar from "../../../assets/google/calendar.svg?raw";
import contacts from "../../../assets/google/contacts.svg?raw";
import docs from "../../../assets/google/docs.svg?raw";
import drive from "../../../assets/google/drive.svg?raw";
import gmail from "../../../assets/google/gmail.svg?raw";
import sheets from "../../../assets/google/sheets.svg?raw";
import sites from "../../../assets/google/sites.svg?raw";
import slides from "../../../assets/google/slides.svg?raw";
import tasks from "../../../assets/google/tasks.svg?raw";
import type { GoogleAccount, GoogleLogin, GoogleOverview, GoogleService, GoogleServiceId } from "../../../core/google/types";
import { moveTab } from "../../move-tab";
import { ConnectorDetail } from "../ConnectorDetail";
import { useOverview } from "../state";
import { AppDetail, AppRow, openAppDetail } from "../AppDetail";
import { closeDialog } from "../../../ui/overlay-state";
import { ask } from "../../dialogs/form";
import { Row, Section } from "../../dialogs/setting-rows";
import "./google.css";
import { connectGoogle } from "./Sharing";
import { cancelSignIn, changeGoogle, useGoogle } from "./state";

export const LOGOS: Readonly<Record<GoogleServiceId, string>> = { gmail, calendar, sheets, docs, sites, drive, tasks, slides, contacts };

const permissions: Record<GoogleServiceId, string> = {
  gmail: "Read email, manage drafts and send mail.",
  calendar: "View your calendars and read, create, edit or delete events.",
  sheets: "Read, create, edit and delete spreadsheets.",
  docs: "Read, create, edit and delete documents.",
  sites: "List sites and see who changed them.",
  drive: "View file names and other metadata across Drive.",
  tasks: "Read, create, edit and delete tasks and task lists.",
  slides: "Read, create, edit and delete presentations.",
  contacts: "Read your contacts.",
};

export const CONNECT_ALL = "Connect all Google apps";

function reviewPermissions(services: readonly GoogleService[]) {
  ask({
    title: CONNECT_ALL,
    text: "Skydocked will request your email address and these permissions for one Google account. For less access, cancel and connect apps individually. You will also choose whether your AI provider may receive this data, unless you already have.",
    fields: (
      <ul className="google-permissions scrolls">
        {services.map(({ id, label }) => (
          <li key={id}>
            <i aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />
            <span><b>{label}</b>{permissions[id]}</span>
          </li>
        ))}
      </ul>
    ),
    confirm: "Continue to Google",
    onSubmit: () => {
      closeDialog();
      void connectGoogle("all");
    },
  });
}

export function ConnectAllGoogle({ overview: { configured, login, services } }: { overview: GoogleOverview }) {
  const available = configured && services.every((service) => service.configured !== false);
  return (
    <button data-google-connect="all" disabled={!available || login?.state === "pending"} onClick={() => reviewPermissions(services)}>
      {CONNECT_ALL}
    </button>
  );
}

const confirmRemove = ({ id, label }: GoogleService, account: GoogleAccount) =>
  ask({
    title: `Remove from ${label}?`,
    text: `Bots can no longer use ${account.email} here. Its other Google services keep working. If this is its last one, Skydocked also deletes the sign-in and tells Google to end it.`,
    confirm: "Remove",
    danger: true,
    onSubmit: () => {
      closeDialog();
      void changeGoogle((client) => client.remove(id, account.id));
    },
  });

function Connecting({ login }: { login: GoogleLogin }) {
  return (
    <>
      <span className="connector-badge" data-account-state="connecting">Connecting...</span>
      {login.url && (
        <a className="pill is-quiet" href={login.url} target="_blank" rel="noreferrer">
          Open the page
        </a>
      )}
      <button className="pill is-quiet" data-google-cancel onClick={() => void cancelSignIn(login)}>
        Cancel
      </button>
    </>
  );
}

function AccountRow({ service, account, login, configured }: { service: GoogleService; account: GoogleAccount; login: GoogleLogin | null; configured: boolean }) {
  const { id, email, problem } = account;
  const isDefault = service.accounts[0]?.id === id;
  const pending = login?.state === "pending";
  const label = isDefault ? `${email} · Default` : email;
  if (pending && login.service === service.id && login.account === id) {
    return <Row label={label}><Connecting login={login} /></Row>;
  }
  return (
    <Row label={label} note={problem}>
      {!problem && <span className="connector-badge" data-account-state="connected">Connected</span>}
      {problem && (
        <button className="pill is-quiet google-reconnect" data-google-reconnect={id} aria-label={`Reconnect ${email} to ${service.label}`} disabled={!configured || pending} onClick={() => void connectGoogle(service.id, id)}>
          Reconnect
        </button>
      )}
      {!isDefault && (
        <button className="pill is-quiet" data-google-default={id} aria-label={`Make ${email} the default ${service.label} account`} onClick={() => void changeGoogle((client) => client.setDefault(service.id, id))}>
          Make default
        </button>
      )}
      <button className="pill is-quiet" data-google-remove={id} aria-label={`Remove ${email} from ${service.label}`} disabled={pending} onClick={() => confirmRemove(service, account)}>
        Remove
      </button>
    </Row>
  );
}

function ServiceCard({ service, login, configured, detail = false, trouble }: { detail?: boolean; trouble?: string | null; service: GoogleService; login: GoogleLogin | null; configured: boolean }) {
  const { id, label, description, accounts } = service;
  const pending = login?.state === "pending";
  const current = login?.service === id ? login : null;
  const reconnecting = accounts.some((account) => account.id === current?.account);
  const lead = <i className="app-tile" aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />;
  const connect = accounts.length === 0 && current?.state !== "pending" && (
    <button className={detail ? "pill is-solid" : "pill is-quiet"} data-google-connect={id}
      aria-label={`Connect ${label}`} disabled={!configured || pending} onClick={() => void connectGoogle(id)}>
      Connect
    </button>
  );
  const accountRows = (
    <>
      {accounts.map((account) => (
        <AccountRow key={account.id} service={service} account={account} login={login} configured={configured} />
      ))}
      {current?.state === "failed" && <p className="connector-trouble google-login" role="alert">{current.error}</p>}
      {current?.state === "pending" && !reconnecting && (
        <Row label="Finish signing in with Google in your browser">
          <Connecting login={current} />
        </Row>
      )}
      {accounts.length > 0 && (
        <button className="google-add" data-google-add={id} disabled={!configured || pending} aria-label={`Add another account to ${label}`} onClick={() => void connectGoogle(id)}>
          + Add another account
        </button>
      )}
    </>
  );
  if (detail) return (
    <AppDetail label={label} note={description} lead={lead} action={connect}>
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      <Section title="Permissions">
        <Row label="Google account access" note={permissions[id]}>{null}</Row>
        <Row label="AI sharing" note="Your AI provider needs separate permission to receive Google data. Manage sharing in Connect apps.">{null}</Row>
      </Section>
      {!configured && <p className="connector-note">{label} is unavailable on this computer.</p>}
      {(accounts.length > 0 || current) && (
        <section className="google-service">
          <h3>Accounts</h3>
          <div className="setting-card">{accountRows}</div>
        </section>
      )}
    </AppDetail>
  );
  return (
    <div className="setting-card google-service" data-google-service={id}>
      <AppRow label={label} note={description} lead={lead} open={() => openGoogleDetail(id, label)}>{connect}</AppRow>
      {accountRows}
    </div>
  );
}

type GoogleTab = GoogleServiceId | "google-workspace";
const tabOrder: readonly GoogleTab[] = ["google-workspace", "gmail", "calendar", "drive", "docs", "sheets", "slides", "sites", "tasks", "contacts"];

function GoogleDetail({ initial, label, connection }: { initial: GoogleTab; label: string; connection: string | undefined }) {
  const { overview, trouble } = useGoogle(false);
  const workspace = useOverview()?.presets.find(preset => preset.id === "google-workspace");
  const [selected, select] = useState(initial);
  const panel = useId();
  const list = useRef<HTMLDivElement>(null);
  const services = new Map(overview?.services.map(item => [item.id, item]));
  const service = selected === "google-workspace" ? undefined : services.get(selected);
  const tabs = tabOrder.filter(id => id === selected || (id === "google-workspace" ? workspace : services.has(id)));
  const title = selected === initial ? label : selected === "google-workspace" ? "Google Workspace" : service?.label ?? "Google apps";
  useLayoutEffect(() => {
    list.current?.closest("dialog")?.setAttribute("aria-label", title);
  }, [title]);

  return (
    <div className="google-details">
      <div ref={list} className="google-tabs" role="tablist" aria-label="Google apps" onKeyDown={moveTab}>
        {tabs.map(id => {
          const name = id === "google-workspace" ? "Workspace" : services.get(id)?.label ?? id;
          return (
            <button key={id} role="tab" id={panel + id} aria-controls={panel} aria-selected={selected === id}
              tabIndex={selected === id ? 0 : -1} onClick={() => select(id)}>
              {name.replace(/^Google /, "")}
            </button>
          );
        })}
      </div>
      <div key={selected} role="tabpanel" id={panel} aria-labelledby={panel + selected} className="scrolls">
        {selected === "google-workspace" ? (
          <ConnectorDetail presetId={selected} {...(connection && { name: connection })} />
        ) : service && overview ? (
          <ServiceCard detail trouble={trouble} service={service} login={overview.login} configured={service.configured ?? overview.configured} />
        ) : <p className="app-detail" role="status">{trouble ?? "This service is unavailable."}</p>}
      </div>
    </div>
  );
}

export const openGoogleDetail = (id: GoogleTab, label: string, connection?: string) =>
  openAppDetail(label, <GoogleDetail initial={id} label={label} connection={connection} />);

export const GoogleServices = ({ overview: { configured, services, login } }: { overview: GoogleOverview }) => (
  <>
    {login?.service === "all" && (login.state === "pending" ? (
      <Row label="Finish signing in to all Google apps in your browser">
        <Connecting login={login} />
      </Row>
    ) : <p className="connector-trouble" role="alert">{login.error}</p>)}
    {!configured && <p className="connector-note">Google is not set up on this computer yet. The person who runs agentd adds the OAuth client once, as docs/connectors.md describes.</p>}
    {configured && services.some((service) => service.configured === false) && <p className="connector-note">Some Google apps are unavailable on this computer.</p>}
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
