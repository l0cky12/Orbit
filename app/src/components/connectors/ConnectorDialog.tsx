import { troubleOf } from "../../native/bridge";
import { closeDialog, openDialog, toast } from "../../ui/overlay-state";
import { ask, Field, textIn } from "../dialogs/form";
import { Fact, Row, Section } from "../dialogs/setting-rows";
import { Switch } from "../Switch";
import type { Connector, ConnectorTool, ServerView } from "./client";
import { change, changeOrTell, titleFor, useConnector } from "./state";
import { statusOf } from "./words";

const addressOf = (server: ServerView) => (server.type === "http" ? server.url : [server.command, ...server.args].join(" "));

function keysOf(server: ServerView): string {
  if (server.type === "stdio") return server.secretEnv.length ? `${server.secretEnv.join(", ")} saved` : "None";
  const { auth } = server;
  if (auth.type === "none") return "None";
  if (auth.type === "token") return `Token saved, sent as ${auth.header}`;
  return auth.signedIn ? "Signed in" : "Not signed in";
}

const confirmDisconnect = (name: string) =>
  ask({
    title: `Disconnect ${titleFor(name)}?`,
    text: "Its keys are deleted from this computer. Bots lose its tools.",
    confirm: "Disconnect",
    danger: true,
    onSubmit: () =>
      void change((client) => client.remove(name)).then(closeDialog, (error: unknown) => toast(troubleOf(error))),
  });

function SignIn({ connector: { name, login, server } }: { connector: Connector }) {
  if (login?.state === "pending")
    return (
      <div className="connector-sign-in">
        <p>Sign in on the page that opens. This window updates when you are done.</p>
        <div className="connector-buttons">
          {login.url && (
            <a className="pill is-solid" href={login.url} target="_blank" rel="noreferrer" data-action="open-sign-in">
              Open the sign-in page
            </a>
          )}
          <button className="pill is-quiet" onClick={() => changeOrTell((client) => client.cancelLogin(name))}>
            Cancel
          </button>
        </div>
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
      </div>
    );
  const signedIn = server.type === "http" && server.auth.type === "oauth" && server.auth.signedIn;
  return (
    <div className="connector-sign-in">
      {login?.error && <p className="connector-trouble" role="alert">{login.error}</p>}
      <button className={signedIn ? "pill is-quiet" : "pill is-solid"} data-action="sign-in" onClick={() => changeOrTell((client) => client.startLogin(name))}>
        {signedIn ? "Sign in again" : "Sign in"}
      </button>
    </div>
  );
}

function Tools({ connector: { name, tools } }: { connector: Connector }) {
  const toggle = ({ name: changed, safe }: ConnectorTool) => {
    const others = tools.filter((tool) => tool.safe && tool.name !== changed).map((tool) => tool.name);
    changeOrTell((client) => client.update(name, { safeTools: safe ? others : [...others, changed] }));
  };
  return (
    <Section title="Tools that run without asking">
      {tools.map((tool) => (
        <Row key={tool.name} label={tool.name} note={tool.description}>
          {tool.readOnly || tool.safe ? (
            <Switch large on={tool.safe} label={`Run ${tool.name} without asking`} data={{ "data-tool": tool.name }} onToggle={() => toggle(tool)} />
          ) : (
            <span className="fact">Always asks</span>
          )}
        </Row>
      ))}
    </Section>
  );
}

function ConnectorPage({ name }: { name: string }) {
  const connector = useConnector(name);
  if (!connector) return <p>This connector is no longer here.</p>;
  const { server, error, enabled, tools } = connector;
  return (
    <div className="connector-page scrolls">
      <Section>
        <Row label={statusOf(connector)} note={error ?? undefined}>
          <Switch large on={enabled} label={`Use ${name}`} data={{ "data-enable": name }} onToggle={() => changeOrTell((client) => client.update(name, { enabled: !enabled }))} />
        </Row>
        <Fact label={server.type === "http" ? "Address" : "Command"} note={addressOf(server)} value="" />
        <Fact label="Keys" note={keysOf(server)} value="" />
      </Section>
      {server.type === "http" && server.auth.type === "oauth" && enabled && <SignIn connector={connector} />}
      {tools.length > 0 && <Tools connector={connector} />}
      <button className="pill is-danger connector-remove" data-action="disconnect" onClick={() => confirmDisconnect(name)}>
        Disconnect
      </button>
    </div>
  );
}

export const openConnector = (name: string) => openDialog({ className: "dialog-connector", title: titleFor(name), body: <ConnectorPage name={name} /> });
