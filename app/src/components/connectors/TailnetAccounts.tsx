import { useRef, useState } from "react";
import type { Connector, TailnetAccount } from "../../core/connectors/types";
import { toast } from "../../ui/overlay-state";
import { ask } from "../dialogs/form";
import { Row, Section } from "../dialogs/setting-rows";
import type { ConnectorsClient } from "./client";
import { changeOrTell, useOverview } from "./state";
import { maskedEmail, TAILNET, tailnetBadgeOf, tailnetNoteOf, tailnetsOf } from "./words";

const OPENED = "Opened the Tailscale sign-in flow in your browser. Return here once it completes.";
const READY = "Select Open the page to sign in to Tailscale. Return here once it completes.";

type Attempt = { id: string; isCancelled: boolean };

const newAttempt = (): Attempt => ({ id: crypto.getRandomValues(new Uint32Array(4)).join("-"), isCancelled: false });

async function openSignIn(client: ConnectorsClient, isOn: boolean, attempt: Attempt, waiting: string, account?: string) {
  if (!isOn) {
    const added = await client.add({ preset: TAILNET, values: {} });
    if (attempt.isCancelled) return added;
  }
  const connector = await client.startLogin(TAILNET, attempt.id, account);
  if (attempt.isCancelled) return client.cancelLogin(TAILNET, attempt.id);
  if (connector.login?.state === "pending") toast(waiting);
  return connector;
}

const confirmRemove = ({ id, login, tailnet }: TailnetAccount) =>
  ask({
    title: `Remove ${login}?`,
    text: `Skydocked signs out of ${tailnet} and deletes its sign-in from this computer.`,
    confirm: "Remove",
    danger: true,
    onSubmit: () => changeOrTell((client) => client.removeAccount(TAILNET, id)),
  });

const Badge = ({ state, children }: { state: string; children: string }) => (
  <span className="connector-badge" data-account-state={state}>
    {children}
  </span>
);

const Connecting = ({ url, onCancel }: { url: string | null; onCancel: () => void }) => (
  <>
    <Badge state="connecting">Connecting...</Badge>
    {url && (
      <a className="pill is-quiet" href={url} target="_blank" rel="noreferrer" data-action="open-sign-in">
        Open the page
      </a>
    )}
    <button className="pill is-quiet" data-action="cancel-sign-in" onClick={onCancel}>
      Cancel
    </button>
  </>
);

export function TailnetAccounts({ connector }: { connector: Connector | undefined }) {
  const [asked, setAsked] = useState<{ account: string | undefined } | null>(null);
  const attempt = useRef<Attempt>(null);
  const viaHome = useOverview()?.viaHome;
  const accounts = tailnetsOf(connector);
  const login = connector?.login ?? null;
  const isPending = asked !== null || login?.state === "pending";
  const signingIn = asked ? asked.account : accounts.find(({ status }) => status === "signing_in")?.id;

  const signIn = (account?: string) => {
    const started = (attempt.current = newAttempt());
    setAsked({ account });
    changeOrTell((client) =>
      openSignIn(client, connector?.enabled === true, started, viaHome ? READY : OPENED, account)
        .catch((error: unknown) => {
          if (!started.isCancelled) throw error;
        })
        .finally(() => setAsked(null)),
    );
  };
  const cancel = () => {
    const started = asked && attempt.current;
    if (started) {
      started.isCancelled = true;
      changeOrTell((client) => client.cancelLogin(TAILNET, started.id).catch(() => {}));
    }
    if (login?.state === "pending" && (!started || login.attempt !== started.id)) changeOrTell((client) => client.cancelLogin(TAILNET, login.attempt));
  };
  const connecting = <Connecting url={login?.url ?? null} onCancel={cancel} />;
  const isAdding = isPending && signingIn === undefined;

  return (
    <div className="connector-accounts">
      {login?.error && <p className="connector-trouble" role="alert">{login.error}</p>}
      <Section title="Accounts">
        {accounts.map((account, index) => (
          <div key={account.id} data-account={account.id}>
            <Row label={maskedEmail(account.login) + (index === 0 ? " · Default" : "")} note={tailnetNoteOf(account)}>
              {isPending && signingIn === account.id ? connecting : <AccountActions account={account} isDefault={index === 0} isPending={isPending} onSignIn={() => signIn(account.id)} />}
            </Row>
          </div>
        ))}
        {(accounts.length === 0 || isAdding) && (
          <div data-account="">
            <Row label={accounts.length === 0 ? "Personal tailnet · Default" : "Another tailnet"} note="Sign in on the Tailscale page in your browser">
              {isAdding ? (
                connecting
              ) : (
                <>
                  <Badge state="off">Not connected</Badge>
                  <button className="pill is-solid" data-action="connect-account" onClick={() => signIn()}>
                    Connect
                  </button>
                </>
              )}
            </Row>
          </div>
        )}
      </Section>
      {accounts.length > 0 && (
        <button className="pill is-quiet connector-more" data-action="add-account" disabled={isPending} onClick={() => signIn()}>
          + Add another account
        </button>
      )}
    </div>
  );
}

interface AccountActionsProps {
  account: TailnetAccount;
  isDefault: boolean;
  isPending: boolean;
  onSignIn: () => void;
}
const AccountActions = ({ account, isDefault, isPending, onSignIn }: AccountActionsProps) => (
  <>
    <Badge state={account.status}>{tailnetBadgeOf(account)}</Badge>
    {account.status === "needs_sign_in" && (
      <button className="pill is-solid" data-action="connect-account" disabled={isPending} onClick={onSignIn}>
        Connect
      </button>
    )}
    {!isDefault && (
      <button className="pill is-quiet" data-action="make-default" onClick={() => changeOrTell((client) => client.update(TAILNET, { defaultAccount: account.id }))}>
        Make default
      </button>
    )}
    <button className="pill is-danger" data-action="remove-account" onClick={() => confirmRemove(account)}>
      Remove
    </button>
  </>
);
