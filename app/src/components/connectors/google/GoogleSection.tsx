import { AppPermissions } from "../AppPermissions";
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
import { AppDetail, AppRow, openAppDetail, type OpenAppDetail } from "../AppDetail";
import { closeDialog, openDialog } from "../../../ui/overlay-state";
import { Icon } from "../../Icon";
import { ask, Field, SubmitForm, textIn } from "../../dialogs/form";
import { useOverview } from "../state";
import { maskedEmail } from "../words";
import { GoogleUninstall } from "./Uninstall";
import { Row, Section } from "../../dialogs/setting-rows";
import "./google.css";
import { cancelSignIn, changeGoogle, finishSignIn, otherAccounts, renameGoogleAccount, signIn, useGoogle } from "./state";

const LOGOS: Readonly<Record<GoogleServiceId, string>> = { gmail, calendar, sheets, docs, sites, drive, tasks, slides, contacts };

export const GoogleTile = ({ id }: { id: GoogleServiceId }) => (
  <i className="app-tile google-tile" aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />
);

const NOT_INCLUDED = "Google sign-in isn't included in this build of Skydocked. Check for an update.";

export const AI_ACCESS = "Your AI provider can use data from the Google apps you connect.";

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

function editNickname(account: GoogleAccount) {
  openDialog({
    className: "dialog-small",
    title: "Edit account nickname",
    body: (
      <SubmitForm confirm="Save" busyLabel="Saving..." troubleClass="connector-trouble"
        submit={(form) => renameGoogleAccount(account.id, textIn(form, "nickname"))}>
        <p>{account.email}</p>
        <Field label="Nickname" name="nickname" defaultValue={account.nickname ?? account.email} maxLength={64} required autoFocus />
        <p>Bots can use this nickname across connected Google apps.</p>
      </SubmitForm>
    ),
  });
}

function chooseAccount(service: GoogleService, accounts: GoogleAccount[], start: (account?: string) => void) {
  if (!accounts.length) {
    start();
    return;
  }
  const connect = (account?: string) => {
    closeDialog();
    start(account);
  };
  openDialog({
    className: "dialog-small",
    title: `Connect ${service.label}`,
    body: (
      <div className="setting-card">
        {accounts.map((account) => (
          <Row key={account.id} label={account.nickname ?? account.email}
            note={account.nickname && account.nickname !== account.email ? account.email : undefined}>
            <button type="button" className="pill is-quiet" aria-label={`Use ${account.email}`} onClick={() => connect(account.id)}>Use account</button>
          </Row>
        ))}
        <Row label="Another Google account">
          <button type="button" className="pill is-quiet" onClick={() => connect()}>Sign in</button>
        </Row>
      </div>
    ),
  });
}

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

function PasteAddress() {
  if (!useOverview()?.viaHome) return null;
  return (
    <form className="google-login" onSubmit={(event) => {
      event.preventDefault();
      void finishSignIn(textIn(new FormData(event.currentTarget), "address").trim());
    }}>
      <Field label="Did the last page not load? Paste its address here" name="address" type="url" required />
      <button className="pill is-quiet">Finish</button>
    </form>
  );
}

const emailInText = /[^\s@]+@[\w.-]+/g;
const connected = <span className="connector-badge" data-account-state="connected">Connected</span>;

function accountLabel(account: GoogleAccount, accounts: readonly GoogleAccount[]) {
  const masked = maskedEmail(account.email);
  const matches = accounts.filter(other => maskedEmail(other.email) === masked);
  if (matches.length === 1) return masked;
  // Keep the numbers stable when changing the default reorders the list.
  const ids = matches.map(other => other.id).sort();
  return `${masked} (${ids.indexOf(account.id) + 1})`;
}

function AccountRow({ service, account, login, configured, reconnect }: { reconnect: () => void; service: GoogleService; account: GoogleAccount; login: GoogleLogin | null; configured: boolean }) {
  const { id, nickname, problem } = account;
  const email = accountLabel(account, service.accounts);
  const isDefault = service.accounts[0]?.id === id;
  const pending = login?.state === "pending";
  const label = isDefault ? `${email} · Default` : email;
  const name = nickname?.toLowerCase();
  const custom = name === "default" || name === account.email.toLowerCase() ? null : nickname;
  const note = [custom, problem].filter(Boolean).join(" · ").replace(emailInText, maskedEmail);
  if (pending && login.service === service.id && login.account === id) {
    return <><Row label={label} note={note}><Connecting login={login} /></Row><PasteAddress /></>;
  }
  return (
    <Row label={(
      <>
        {label}
        <button type="button" className="google-nickname" data-google-rename={id} aria-label={`Edit nickname for ${email}`} onClick={() => editNickname(account)}>
          <Icon name="edit" size={14} />
        </button>
      </>
    )} note={note}>
      {!problem && connected}
      {problem && (
        <button className="pill is-quiet google-reconnect" data-google-reconnect={id} aria-label={`Reconnect ${email} to ${service.label}`} disabled={!configured || pending} onClick={reconnect}>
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

function ServiceCard({ service, login, configured, detail = false, trouble, openDetail }: { openDetail?: OpenAppDetail; detail?: boolean; trouble?: string | null; service: GoogleService; login: GoogleLogin | null; configured: boolean }) {
  const { id, label, description, accounts } = service;
  const pending = login?.state === "pending";
  const current = login?.service === id ? login : null;
  const reconnecting = accounts.some((account) => account.id === current?.account);
  const start = (account?: string) => signIn(id, account);
  const disabled = !configured || pending;
  const reusable = otherAccounts(service);
  const retryAccount = reconnecting || reusable.some(({ id }) => id === current?.account) ? current?.account ?? undefined : undefined;
  const lead = <GoogleTile id={id} />;
  const show = () => openGoogleDetail(id, label, openDetail);
  const connect = accounts.length === 0 && current?.state !== "pending" && (
    <button className={detail ? "pill is-solid" : "pill is-quiet"} data-google-connect={id}
      aria-label={`Connect ${label}`} aria-description={AI_ACCESS} disabled={disabled} onClick={() => chooseAccount(service, reusable, start)}>
      Connect
    </button>
  );
  const useAnother = current?.account && !reconnecting && (
    <button className="pill is-quiet" data-google-other={id} onClick={() => void cancelSignIn(current).then(() => start())}>
      Use another account
    </button>
  );
  const signInStatus = (
    <>
      {current?.state === "failed" && (
        <div className="google-login">
          <p className="connector-trouble" role="alert">{current.error?.replace(emailInText, address => detail ? maskedEmail(address) : "[hidden]")}</p>
          <button className="pill is-quiet" disabled={disabled} onClick={() => start(retryAccount)}>Try again</button>
          {useAnother}
        </div>
      )}
      {current?.state === "pending" && (!detail || !reconnecting) && (
        <>
          <Row label="Finish signing in with Google in your browser">
            <Connecting login={current} />
            {useAnother}
          </Row>
          <PasteAddress />
        </>
      )}
    </>
  );
  if (detail) return (
    <AppDetail appId={`google:${id}`} label={label} note={description} lead={lead} action={accounts.length ? <GoogleUninstall service={service} /> : connect}>
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      {!configured && <p className="connector-note">{NOT_INCLUDED}</p>}
      {(accounts.length > 0 || current) && (
        <section className="google-service">
          <h3>Accounts</h3>
          <div className="setting-card">
            {accounts.map((account) => (
              <AccountRow key={account.id} service={service} account={account} login={login} configured={configured} reconnect={() => start(account.id)} />
            ))}
            {signInStatus}
            {accounts.length > 0 && (
              <button className="google-add" data-google-add={id} aria-description={AI_ACCESS} disabled={disabled} aria-label={`Add another account to ${label}`} onClick={() => chooseAccount(service, reusable, start)}>
                + Add another account
              </button>
            )}
          </div>
        </section>
      )}
      {accounts.length > 0 && <AppPermissions key={id} label={label} server={`orbit-${id}`} />}
      <Section title="Google access">
        <Row label="Google account access" note={permissions[id]}>{null}</Row>
        <Row label="AI access" note={AI_ACCESS}>{null}</Row>
      </Section>
    </AppDetail>
  );
  return (
    <div className="setting-card google-service" data-google-service={id}>
      <AppRow label={label} note={description} lead={lead} open={show}>
        {accounts.length > 0 ? (
          <button className="pill is-quiet" aria-label={`Manage ${label}`} onClick={show}>Manage</button>
        ) : connect}
      </AppRow>
      {accounts.length === 0 && signInStatus}
    </div>
  );
}

function GoogleDetail({ id }: { id: GoogleServiceId }) {
  const { overview, trouble } = useGoogle(false);
  const service = overview?.services.find(item => item.id === id);
  return service && overview ? (
    <ServiceCard detail trouble={trouble} service={service} login={overview.login} configured={service.configured ?? overview.configured} />
  ) : <p className="app-detail" role="status">{trouble ?? "This service is unavailable."}</p>;
}

export const openGoogleDetail = (
  id: GoogleServiceId, label: string, open: OpenAppDetail = openAppDetail,
) => open(label, <GoogleDetail id={id} />);

export const GoogleServiceRow = ServiceCard;

export function GoogleAvailability({ overview }: { overview: GoogleOverview }) {
  if (!overview.configured) return <p className="connector-note">{NOT_INCLUDED}</p>;
  if (overview.services.some(service => service.configured === false)) {
    return <p className="connector-note">Some Google apps are unavailable on this computer.</p>;
  }
  return null;
}

export const GoogleTrouble = ({ trouble }: { trouble: string }) => (
  <Section title="Google">
    <p className="connector-trouble google-login" role="alert">{trouble}</p>
  </Section>
);
