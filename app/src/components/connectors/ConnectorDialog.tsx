import type { Connector, ServerView } from "../../core/connectors/types";
import { isSimulated, troubleOf } from "../../native/bridge";
import { openDialog, toast, topDialog } from "../../ui/overlay-state";
import { ask, Field, textIn } from "../dialogs/form";
import { Row, Section } from "../dialogs/setting-rows";
import { AppPermissions } from "./AppPermissions";
import { EnableSwitch } from "./EnableSwitch";
import { HealthSection, reconnect } from "./Health";
import { Secret } from "./Secret";
import { change, changeOrTell, titleFor, useConnector, useOverview, useTrouble } from "./state";
import { TailnetAccounts } from "./TailnetAccounts";
import { noteOf, oauthOf, statusOf, TAILNET, usesToken } from "./words";

type AddressedServer = Exclude<ServerView, { type: "tailnet" }>;

const addressOf = (server: AddressedServer) => (server.type === "stdio" ? [server.command, ...server.args].join(" ") : server.url);

function keysOf(server: AddressedServer): string {
  if (server.type === "stdio") return server.secretEnv.length ? `${server.secretEnv.join(", ")} saved` : "None";
  const { auth } = server;
  switch (auth.type) {
    case "none":
      return "None";
    case "token":
      return "header" in auth ? `Token saved, sent as ${auth.header}` : "Token saved";
    case "oauth":
      if (auth.signedIn && auth.account) return `Signed in as ${auth.account}`;
      return auth.signedIn ? "Signed in" : "Not signed in";
    case "cli":
      return `Uses the sign-in of ${auth.program} on this computer`;
  }
}

function confirmDisconnect(name: string, inline: boolean) {
  const dialog = !inline && topDialog();
  const title = titleFor(name);
  ask({
    title: `Disconnect ${title}?`,
    text: "Its keys are deleted from this computer. Bots lose its tools.",
    confirm: "Disconnect",
    danger: true,
    onSubmit: () =>
      void change((client) => client.remove(name)).then(
        () => dialog && dialog === topDialog() ? dialog.close() : toast(`Disconnected ${title}`),
        (error: unknown) => toast(troubleOf(error)),
      ),
  });
}

export function openGitHubPage() {
  if (!isSimulated) window.open("https://github.com/login/device", "_blank", "noopener,noreferrer");
}

function SignIn({ connector: { name, login, server, preset } }: { connector: Connector }) {
  const overview = useOverview();
  const github = preset === "github" ? overview?.presets.find(({ id }) => id === preset) : undefined;
  const installing = login?.phase === "install";
  if (login?.state === "pending")
    return (
      <div className="connector-sign-in">
        {github?.githubApp ? (
          <p>{installing
            ? "Choose an account and all or selected repositories on GitHub. If your organization requires approval, ask an owner to approve the installation."
            : "Sign in on GitHub. For a new installation, choose an account and which repositories Skydocked can access."} Skydocked updates automatically.</p>
        ) : preset === "github" && !login.userCode ? <p>Waiting for a GitHub code…</p> : login.userCode ? (
          <p>Enter <strong>{login.userCode}</strong> on GitHub and approve access. Skydocked updates automatically.</p>
        ) : (
          <p>Sign in on the page that opens. This window updates when you are done.</p>
        )}
        <div className="connector-buttons">
          {login.url && (
            <a className="pill is-solid" href={login.url} target="_blank" rel="noreferrer" data-action="open-sign-in">
              {installing ? "Choose repositories" : "Open the sign-in page"}
            </a>
          )}
          <button className="pill is-quiet" onClick={() => changeOrTell((client) => client.cancelLogin(name))}>
            Cancel
          </button>
        </div>
        {(preset !== "github" || (github?.githubApp && !installing)) && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const address = textIn(new FormData(event.currentTarget), "address").trim();
              changeOrTell((client) => client.finishLogin(name, address));
            }}
          >
            <Field label="Did the last page not load? Paste its address here" name="address" type="url" required />
            <button className="pill is-quiet">Finish</button>
          </form>
        )}
      </div>
    );
  const { signedIn, installations } = oauthOf(server) ?? {};
  if (github?.cli) {
    return <p>Browser sign-in is unavailable. To use the GitHub CLI or a personal access token, disconnect GitHub and connect it again.</p>;
  }
  return (
    <div className="connector-sign-in">
      {installations && (
        <>
          <Section title="Repository access">
            {installations.map(({ id, owner, selection, organization }) => (
              <Row key={id} label={owner} note={selection === "all" ? "All repositories" : "Selected repositories"}>
                <a className="pill is-quiet" target="_blank" rel="noreferrer"
                  href={`https://github.com/${organization ? `organizations/${encodeURIComponent(owner)}/` : ""}settings/installations/${id}`}>
                  Manage access
                </a>
              </Row>
            ))}
          </Section>
          <p>Skydocked can use repositories you and the app can both access. Public repositories remain readable.</p>
          {github?.githubApp && <a className="pill is-quiet" href={github.setupUrl} target="_blank" rel="noreferrer">Add an account or organization</a>}
        </>
      )}
      {login?.error && <p className="connector-trouble" role="alert">{login.error}</p>}
      <button className={signedIn ? "pill is-quiet" : "pill is-solid"} data-action="sign-in" onClick={() => {
        if (preset === "github" && !github?.githubApp) openGitHubPage();
        changeOrTell((client) => client.startLogin(name));
      }}>
        {signedIn ? "Sign in again" : github?.githubApp ? "Sign in with GitHub" : "Sign in"}
      </button>
    </div>
  );
}

const replaceToken = (name: string, form: HTMLFormElement) =>
  changeOrTell(async (client) => {
    const connector = await client.update(name, { token: textIn(new FormData(form), "token").trim() });
    form.reset();
    toast("Token replaced");
    return connector;
  });

const ReplaceToken = ({ name }: { name: string }) => (
  <div className="connector-sign-in">
    <form
      onSubmit={(event) => {
        event.preventDefault();
        replaceToken(name, event.currentTarget);
      }}
    >
      <Secret label="New token" name="token" />
      <button className="pill is-quiet" data-action="replace-token">
        Replace token
      </button>
    </form>
  </div>
);

export function ConnectorPage({ name, inline = false, removable = true }: { name: string; inline?: boolean; removable?: boolean }) {
  const connector = useConnector(name);
  const trouble = useTrouble();
  const disconnect = removable && (
    <button className="pill is-danger connector-remove" data-action="disconnect" onClick={() => confirmDisconnect(name, inline)}>
      Disconnect
    </button>
  );
  if (connector ? connector.server.type === "tailnet" && connector.status === "needs_sign_in" && connector.server.accounts.length === 0 : name === TAILNET)
    return (
      <div className="connector-page scrolls">
        <TailnetAccounts connector={connector} />
        {connector && connector.login?.state !== "pending" && disconnect}
      </div>
    );
  if (!connector) return <p>This connector is no longer here.</p>;
  const { server, status, error, enabled, tools } = connector;
  return (
    <div className="connector-page scrolls">
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      {server.type === "tailnet" && <TailnetAccounts connector={connector} />}
      <Section title={server.type === "tailnet" ? "Connection" : "Account"}>
        <Row label={inline && status === "connected" ? "Connected" : statusOf(connector)}
          note={inline && status === "connected" ? noteOf(connector) : error ?? undefined}>
          {enabled && (
            <button className="pill is-quiet" data-action="reconnect" disabled={status === "connecting"} onClick={() => reconnect(name)}>
              Reconnect
            </button>
          )}
          <EnableSwitch connector={connector} />
        </Row>
        {server.type !== "tailnet" && !(server.type === "service" && server.auth.type === "cli") && (
          <Row label={server.type === "stdio" ? "Command" : "Address"} note={addressOf(server)}>
            {null}
          </Row>
        )}
        {server.type !== "tailnet" && (
          <Row label="Keys" note={keysOf(server)}>
            {null}
          </Row>
        )}
      </Section>
      {enabled && oauthOf(server) && <SignIn connector={connector} />}
      {usesToken(server) && <ReplaceToken name={name} />}
      {enabled && status === "connected" && <AppPermissions server={name} sample={tools}
        note={connector.preset === "cloudflare"
          ? "Cloudflare’s Execute action can read and change resources within the scope of your Cloudflare sign-in."
          : "Access is limited to the resources this connection can reach."} />}
      {enabled && <HealthSection connector={connector} />}
      {disconnect}
    </div>
  );
}

export const openConnector = (name: string, title = titleFor(name)) =>
  openDialog({ className: "dialog-wide dialog-connector", title, ...(name === TAILNET && { icon: "tailscale" }), body: <ConnectorPage name={name} /> });
