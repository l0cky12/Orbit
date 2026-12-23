import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { troubleOf } from "../../native/bridge";
import { brands, EFFORT_NAMES, type Brand, type BrandId } from "../../core/providers/catalog";
import { waitingLogins } from "../../core/providers/store";
import type { CliStatus, Login, Overview } from "../../core/providers/types";
import { copyText } from "../../ui/actions";
import { providers, useProviders } from "../../ui/models";
import { toast } from "../../ui/overlay-state";
import { BrandLogo } from "../models/BrandLogo";

const POLL_MS = 1000;

type Tone = "good" | "wait" | "quiet";

const Chip = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className="provider-chip" data-tone={tone}>{children}</span>
);

function chipOf({ path, signedIn, login }: CliStatus): [Tone, string] {
  if (login?.state === "pending") return ["wait", "Signing in"];
  if (!path) return ["quiet", "Not installed"];
  if (signedIn === null) return ["quiet", "Unknown"];
  return signedIn ? ["good", "Signed in"] : ["quiet", "Signed out"];
}

const ENDINGS: Readonly<Record<Exclude<Login["state"], "pending" | "completed">, string>> = {
  failed: "The sign-in failed. Start again.",
  timed_out: "The sign-in took too long. Start again.",
  cancelled: "Sign-in cancelled.",
};

/** Runs one request at a time, and shows why agentd refused it. */
function useRequest() {
  const [busy, setBusy] = useState(false);
  const run = async (request: Promise<void>) => {
    setBusy(true);
    await request.catch((error: unknown) => toast(troubleOf(error)));
    setBusy(false);
  };
  return [busy, run] as const;
}

function CodeForm({ cli }: { cli: CliStatus }) {
  const [code, setCode] = useState("");
  const [busy, run] = useRequest();
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const typed = code.trim();
    if (!typed) return;
    setCode("");
    void run(providers.submit(cli.provider, typed));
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

function PendingLogin({ cli, login: { url, code, acceptsCode } }: { cli: CliStatus; login: Login }) {
  if (!url) return <p className="login-panel">Waiting for the sign-in page from {cli.name}</p>;
  return (
    <div className="login-panel">
      <p>{code ? "Open the sign-in page and enter this code." : "Open the sign-in page and follow its steps."}</p>
      <div className="login-actions">
        <a className="pill is-solid" href={url} target="_blank" rel="noreferrer noopener">Open sign-in page</a>
        <button className="pill is-quiet" onClick={() => void copyText(url, "Copied sign-in link")}>Copy link</button>
      </div>
      <code className="login-url">{url}</code>
      {code && (
        <div className="login-actions">
          <output className="login-device" aria-label="Device code">{code}</output>
          <button className="pill is-quiet" onClick={() => void copyText(code, "Copied device code")}>Copy code</button>
        </div>
      )}
      {acceptsCode && <CodeForm cli={cli} />}
    </div>
  );
}

function LoginState({ cli }: { cli: CliStatus }) {
  const { login, signedIn } = cli;
  if (login?.state === "pending") return <PendingLogin cli={cli} login={login} />;
  if (!login || login.state === "completed" || (signedIn && login.state !== "failed")) return null;
  return <p className="login-panel" role="status" data-state={login.state}>{login.error ?? ENDINGS[login.state]}</p>;
}

function CliRow({ cli }: { cli: CliStatus }) {
  const [busy, run] = useRequest();
  const { provider, name, path, version, signedIn, models, login } = cli;
  const pending = login?.state === "pending";
  const [tone, status] = chipOf(cli);
  return (
    <li className="cli" data-cli={provider}>
      <div className="cli-row">
        <BrandLogo provider={provider} />
        <span>
          <b>{name}</b>
          {path ? (
            <small>
              {version && `${version} · `}
              <code title={path}>{path}</code>
            </small>
          ) : (
            <small>Install {name} on the computer that runs agentd, then check again.</small>
          )}
          {models.length > 0 && <small className="cli-models">{models.map((model) => model.name).join(" · ")}</small>}
        </span>
        <Chip tone={tone}>{status}</Chip>
        {pending ? (
          <button className="pill is-quiet" disabled={busy} onClick={() => void run(providers.cancel(provider))}>Cancel</button>
        ) : (
          path && (
            <button className="pill is-quiet" disabled={busy} onClick={() => void run(providers.start(provider, "browser"))}>
              {signedIn ? "Reconnect" : "Sign in"}
            </button>
          )
        )}
      </div>
      {!pending && path && provider === "codex-cli" && (
        <button className="link-button cli-device" disabled={busy} onClick={() => void run(providers.start(provider, "device"))}>
          Use a code on another device
        </button>
      )}
      <LoginState cli={cli} />
    </li>
  );
}

interface KeySetup {
  readonly variable?: string;
  readonly fileWorks: boolean;
}

/** agentd takes the Anthropic key only from its environment. It also looks in secrets.json for the others. */
const SETUPS: Readonly<Record<BrandId, KeySetup>> = {
  openai: { variable: "OPENAI_API_KEY", fileWorks: true },
  anthropic: { variable: "ANTHROPIC_API_KEY", fileWorks: false },
  ollama: { fileWorks: false },
  gemini: { variable: "GEMINI_API_KEY", fileWorks: true },
  openrouter: { variable: "OPENROUTER_API_KEY", fileWorks: true },
  xai: { variable: "XAI_API_KEY", fileWorks: true },
};

function SetupSteps({ brand: { id, name } }: { brand: Brand }) {
  const { variable, fileWorks } = SETUPS[id];
  return (
    <div className="key-steps" id={`setup-${id}`}>
      <p>Orbit can't save keys yet. On the computer that runs agentd:</p>
      <ol>
        {variable ? (
          <li>
            Set <code>{variable}</code> in the environment of agentd
            {fileWorks && <>, or add it to <code>secrets.json</code> in the agentd home and give the file mode 600</>}.
          </li>
        ) : (
          <li>Start {name}. It needs no key.</li>
        )}
        <li>Set <code>provider.kind</code> to <code>{id}</code> in <code>config.json</code>{id !== "anthropic" && <>, with a <code>model</code></>}.</li>
        <li>Restart agentd.</li>
      </ol>
      {variable && (
        <button className="link-button" onClick={() => void copyText(variable, `Copied ${variable}`)}>Copy variable name</button>
      )}
    </div>
  );
}

function KeyCard({ brand, configured }: { brand: Brand; configured: Overview["configured"] }) {
  const [open, setOpen] = useState(false);
  const { id, name } = brand;
  const used = configured.provider === id;
  const { model, effort } = configured;
  const usedModel = [model, effort && EFFORT_NAMES[effort]].filter(Boolean).join(" · ");
  return (
    <li className="key-card" data-provider={id}>
      <BrandLogo provider={id} />
      <span>
        <b>{name}</b>
        <small>{used ? usedModel : SETUPS[id].variable ? "API key" : "Local · No key"}</small>
      </span>
      <Chip tone={used ? "good" : "quiet"}>{used ? "In use" : "Not in use"}</Chip>
      <button className="pill is-quiet" aria-expanded={open} aria-controls={`setup-${id}`} aria-label={`Set up ${name}`} onClick={() => setOpen(!open)}>
        Set up
      </button>
      {open && <SetupSteps brand={brand} />}
    </li>
  );
}

export function Providers() {
  const { overview, checking, trouble } = useProviders();
  const polling = waitingLogins(overview).length > 0 && !trouble;
  useEffect(() => void providers.load(), []);
  useEffect(() => {
    if (!polling) return;
    let timer = 0;
    let open = true;
    const wait = () => {
      timer = window.setTimeout(() => void providers.poll().then(() => open && wait()), POLL_MS);
    };
    wait();
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [polling]);

  return (
    <div className="providers" aria-busy={checking}>
      {trouble && <p className="providers-trouble" role="alert">{trouble}</p>}
      <section>
        <header>
          <h3>CLI subscriptions</h3>
          <button className="link-button" data-action="check-providers" disabled={checking} onClick={() => void providers.load()}>
            {checking ? "Checking" : "Check again"}
          </button>
        </header>
        <p>Sign in through the installed CLI to use your existing plan.</p>
        {overview && <ul className="cli-list">{overview.cli.map((cli) => <CliRow cli={cli} key={cli.provider} />)}</ul>}
      </section>
      {overview && (
        <section>
          <h3>API key providers</h3>
          <p>agentd uses one of these at a time and doesn't report which keys are set.</p>
          <ul className="key-grid">
            {brands.map((brand) => <KeyCard brand={brand} configured={overview.configured} key={brand.id} />)}
          </ul>
        </section>
      )}
    </div>
  );
}
