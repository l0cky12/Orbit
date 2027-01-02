import { useEffect, useRef, useState, type FormEvent } from "react";
import { isUsable, type Model } from "../../core/providers/catalog";
import type { CliStatus, Install, Login, LoginMethod } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { copyText } from "../../ui/actions";
import { aimAt, opensSignIn, providers } from "../../ui/models";
import { toast } from "../../ui/overlay-state";
import { ProviderRow, type Tone } from "./provider-row";

/** People know their subscription, not the program that opens it. A program can also be signed in with an account that pays per use, so the notes don't say who pays. */
const NOTES: Readonly<Record<string, string>> = {
  "claude-cli": "Works with your Claude subscription",
  "codex-cli": "Works with your ChatGPT subscription",
  "grok-cli": "Works with your Grok subscription",
  "opencode-cli": "Has some models that need no account",
};
export const cliNoteOf = ({ provider, agent }: CliStatus) => agent?.description ?? NOTES[provider];

export function chipOf({ path, problem, signedIn, login, install, agent, methods, usesApiKey }: CliStatus): [Tone, string] {
  if (agent?.configuration?.disabled) return ["quiet", "Disabled"];
  if (install?.run?.state === "pending") return ["wait", "Installing"];
  if (login?.state === "pending") return ["wait", "Signing in"];
  if (!path || problem) {
    if (install?.run?.state === "failed") return ["bad", "Install failed"];
    return path ? ["bad", "Not usable"] : ["quiet", "Not installed"];
  }
  if (signedIn === null) return ["quiet", "Unknown"];
  if (agent && (usesApiKey || !methods.length)) return signedIn ? ["good", usesApiKey ? "Key set" : "Ready"] : ["quiet", "No key"];
  return signedIn ? ["good", "Signed in"] : ["quiet", "Signed out"];
}

type Ending = Exclude<Login["state"], "pending" | "completed">;

const LOGIN_ENDINGS: Readonly<Record<Ending, string>> = {
  failed: "The sign-in failed. Start again.",
  timed_out: "The sign-in took too long. Start again.",
  cancelled: "Sign-in cancelled.",
};

const INSTALL_ENDINGS: Readonly<Record<Ending, string>> = {
  failed: "The install failed.",
  timed_out: "The install took too long.",
  cancelled: "Install cancelled.",
};

function useRequest() {
  const [busy, setBusy] = useState(false);
  const run = async (request: Promise<unknown>) => {
    setBusy(true);
    await request.catch((error: unknown) => toast(troubleOf(error)));
    setBusy(false);
  };
  return [busy, run] as const;
}

type LoginTarget = CliStatus & { account?: string };

function CodeForm({ cli }: { cli: LoginTarget }) {
  const [code, setCode] = useState("");
  const [busy, run] = useRequest();
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const typed = code.trim();
    if (!typed) return;
    setCode("");
    void run(cli.account ? providers.account(cli.provider, { action: "submit", id: cli.account, code: typed }) : providers.submit(cli.provider, typed));
  };
  return (
    <form className="login-code" onSubmit={onSubmit}>
      <input
        type="text"
        aria-label={`Sign-in code for ${cli.name}`}
        placeholder="Paste the code from the page"
        autoComplete="off"
        spellCheck={false}
        value={code}
        onChange={({ target }) => setCode(target.value)}
      />
      <button className="pill is-solid" disabled={busy || !code.trim()}>Submit code</button>
    </form>
  );
}

function PendingLogin({ cli, login: { url, code, acceptsCode } }: { cli: LoginTarget; login: Login }) {
  if (!url) return <p className="login-panel">Waiting for the sign-in page from {cli.name}</p>;
  return (
    <div className="login-panel">
      <p>{code ? "Open the sign-in page and enter this code." : "Open the sign-in page and follow its steps."}</p>
      {code && (
        <div className="login-actions">
          <output className="login-device" aria-label="Device code">{code}</output>
          <button className="pill is-quiet" onClick={() => void copyText(code, "Copied device code")}>Copy code</button>
        </div>
      )}
      <div className="login-actions">
        <a className="pill is-solid" href={url} target="_blank" rel="noreferrer noopener">Open sign-in page</a>
        <button className="pill is-quiet" onClick={() => void copyText(url, "Copied sign-in link")}>Copy link</button>
      </div>
      <code className="login-url">{url}</code>
      {acceptsCode && <CodeForm cli={cli} />}
    </div>
  );
}

export function LoginState({ cli }: { cli: LoginTarget }) {
  const { login, signedIn } = cli;
  if (login?.state === "pending") return <PendingLogin cli={cli} login={login} />;
  if (!login || login.state === "completed" || (signedIn && login.state !== "failed")) return null;
  return <p className="login-panel" role="status" data-state={login.state}>{login.error ?? LOGIN_ENDINGS[login.state]}</p>;
}

function Output({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => void box.current?.scrollTo({ top: box.current.scrollHeight }), [text]);
  return <pre className="install-output scrolls" role="log" aria-label="Installer output" tabIndex={0} ref={box}>{text}</pre>;
}

const installNoteOf = ({ name, path, methods }: CliStatus, { state, error }: Install) => {
  if (state === "pending") return `Installing ${name}.${methods.length ? " Sign-in starts when it is done." : ""}`;
  if (state === "completed") return `The installer finished, but agentd ${path ? `finds ${path} first and can't use it. Remove or update that one, then check` : `can't find ${name}. Check`} again.`;
  return error ?? INSTALL_ENDINGS[state];
};

export function InstallState({ cli }: { cli: LoginTarget }) {
  const run = cli.install?.run;
  if (!run || (isUsable(cli) && run.state !== "pending")) return null;
  return (
    <div className="login-panel" data-state={run.state}>
      <p role="status">{installNoteOf(cli, run)}</p>
      {run.output && <Output text={run.output} />}
    </div>
  );
}

/** `install` says what the button of a missing program is called. */
export function CliAction({ cli, install: installLabel = "Install" }: { cli: LoginTarget; install?: string }) {
  const [busy, run] = useRequest();
  const { provider, name, signedIn, login, install, methods: [method] } = cli;
  const button = (label: string, request: () => Promise<unknown>) => (
    <button className="pill is-quiet" aria-label={`${label}: ${name}`} disabled={busy} onClick={() => void run(request())}>{label}</button>
  );
  if (install?.run?.state === "pending") return button("Cancel", () => providers.cancelInstall(provider));
  if (login?.state === "pending") return button("Cancel", () => cli.account ? providers.account(provider, { action: "cancel", id: cli.account }) : providers.cancel(provider));
  const setUp = (request: () => Promise<unknown>) => () => {
    aimAt(provider);
    opensSignIn(provider);
    return request();
  };
  if (!isUsable(cli)) return install && button(install.run && install.run.state !== "completed" ? "Try again" : installLabel, setUp(() => providers.install(provider)));
  if (!method) return undefined;
  const { account } = cli;
  return button(signedIn ? "Reconnect" : "Sign in", account ? () => providers.account(provider, { action: "login", id: account, method }) : setUp(() => providers.start(provider, method)));
}

export const otherMethodText = (method: LoginMethod) => method === "device" ? "Use a code on another device" : "Sign in with this computer's browser";

export function OtherMethod({ cli }: { cli: LoginTarget }) {
  const { provider, login, methods: [, other] } = cli;
  const [busy, run] = useRequest();
  if (!isUsable(cli) || !other || login?.state === "pending") return null;
  return (
    <button className="link-button cli-device" disabled={busy} onClick={() => void run(cli.account ? providers.account(provider, { action: "login", id: cli.account, method: other }) : providers.start(provider, other))}>
      {otherMethodText(other)}
    </button>
  );
}

export function CliRow({ cli, models }: { cli: LoginTarget; models?: readonly Model[] }) {
  const { provider, name } = cli;
  const [tone, status] = chipOf(cli);
  return (
    <ProviderRow provider={provider} name={name} note={<CliNote cli={cli} />} tone={tone} status={status} action={<CliAction cli={cli} />} {...(models && { models })}>
      <InstallState cli={cli} />
      <OtherMethod cli={cli} />
      <LoginState cli={cli} />
    </ProviderRow>
  );
}

export function CliNote({ cli }: { cli: CliStatus }) {
  const { provider, path, version, problem, install } = cli;
  return (
    <>
      {path && <small>{version && `${version} · `}<code>{path}</code></small>}
      {path && problem && <small className="provider-problem">{problem}</small>}
      {!isUsable(cli) && install && <small>Install runs <code>{install.command}</code></small>}
      {provider === "opencode-cli" && (
        <small>It can also reach OpenRouter and DeepSeek models once you connect them in a terminal with <code>opencode auth login</code>.</small>
      )}
    </>
  );
}
