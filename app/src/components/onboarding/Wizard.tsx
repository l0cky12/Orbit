import { useEffect, useRef, useState } from "react";
import { brandOf, isUsable, modelsOf, type BrandId, type Model } from "../../core/providers/catalog";
import { firstModelOf } from "../../core/providers/readiness";
import type { ApiProvider, Cli, CliStatus, Overview } from "../../core/providers/types";
import { CHIEF_OF_STAFF } from "../../core/fresh";
import { wordsOf } from "../../core/introduction";
import { useStore } from "../../lib/store";
import { build } from "../../ui/build";
import { useLocalAi } from "../../ui/local-ai";
import { answerWith, chooseModel, providers, useChoice } from "../../ui/models";
import { introduction } from "../../ui/introduction";
import { mode, useWorld } from "../../ui/session";
import { HOME, openSettings } from "../dialogs/settings";
import { chipOf, CliAction, InstallState, LoginState, OtherMethod } from "../dialogs/provider-cli";
import { keyBrands, ModelKeyForm } from "../dialogs/provider-keys";
import { ProviderRow, type Tone } from "../dialogs/provider-row";
import { HOME_KEYS, useLiveProviders } from "../dialogs/providers";
import { cssVars } from "../Avatar";
import { PickerTrigger } from "../models/PickerTrigger";
import { About } from "./About";
import { CommandCheck } from "./CommandCheck";
import { Host } from "./Host";
import { LocalAi } from "./LocalAi";
import { Picked } from "./Picked";
import { answerOf, moodOf, setupOf, type Setup } from "./setup";
import { useAgentd } from "./use-agentd";

const isHome = mode.kind === "home";

/** People know their subscription, not the program that opens it. A program can also be signed in with an account that pays per use, so the notes don't say who pays. */
const NOTES: Readonly<Record<Cli, string>> = {
  "claude-cli": "Works with your Claude subscription",
  "codex-cli": "Works with your ChatGPT subscription",
  "grok-cli": "Works with your Grok subscription",
  "opencode-cli": "Has some models that need no account",
};

interface RowProps {
  readonly overview: Overview;
  /** The overview is from before a failed check, so a row must not say that its account works. */
  readonly isStale: boolean;
  readonly inUse: string | null;
  readonly onUse: (provider: string) => void;
}

const UseButton = ({ provider, name, onUse }: { provider: string; name: string; onUse: () => void }) => (
  <button className="pill is-quiet" data-use={provider} aria-label={`Use ${name}`} onClick={onUse}>Use</button>
);

function CliEntry({ cli, overview, isStale, inUse, onUse, onTry, checking }: RowProps & { cli: CliStatus; checking: boolean; onTry: (model: Model) => void }) {
  const { provider, name } = cli;
  const answer = answerOf(provider, overview);
  const isBusy = cli.login?.state === "pending" || cli.install?.run?.state === "pending";
  /* The CLI reports a new sign-in only in the next overview, which takes seconds. */
  const isConfirming = checking && cli.login?.state === "completed" && !cli.signedIn;
  const isReady = answer.state === "ready" && !isBusy;
  const isOutdated = isReady && isStale;
  const model = isReady ? firstModelOf(cli, overview) : undefined;
  const untested = !isStale && !isBusy && !isConfirming && answer.state === "unknown" ? modelsOf(overview).find((each) => each.provider === provider) : undefined;
  const [tone, status]: [Tone, string] = isConfirming ? ["wait", "Checking"]
    : isOutdated ? ["quiet", "Not checked"]
    : isReady && inUse === provider ? ["good", "In use"]
    : answer.state === "unknown" && !isBusy ? ["quiet", "Can't tell"]
    : chipOf(cli);
  const action = isConfirming || isOutdated || (model && inUse === provider) ? null
    : model ? <UseButton provider={provider} name={name} onUse={() => onUse(provider)} />
    : <CliAction cli={cli} install="Set up" />;
  return (
    <ProviderRow provider={provider} name={name} note={<><small>{NOTES[provider]}</small>{cli.path && cli.problem && <small className="provider-problem">{cli.problem}</small>}</>} tone={tone} status={status} action={action}>
      <InstallState cli={cli} />
      {!isReady && !isConfirming && <OtherMethod cli={cli} />}
      <LoginState cli={cli} />
      {isReady && !isStale && !model && inUse !== provider && <p className="onboarding-hint">You are signed in, but {name} lists no models. Check that your plan includes {name}, then choose Check again.</p>}
      {untested && inUse !== provider && (
        <p className="onboarding-hint">
          {name} doesn't say whether you are signed in. Sign in again, or <button className="link-button" data-use={provider} onClick={() => onTry(untested)}>try it as it is</button>.
        </p>
      )}
    </ProviderRow>
  );
}

function ApiEntry({ api: { provider, key, modelsProblem }, overview, isStale, inUse, onUse }: RowProps & { api: ApiProvider }) {
  const answer = answerOf(provider, overview);
  const model = firstModelOf({ provider }, overview);
  // Without a key, most of the list never had a chance to work. Only what somebody set up is worth a row.
  const isBroken = Boolean(modelsProblem) && (key?.configured || provider === overview.configured.provider);
  if (!model && !isBroken) return null;
  const name = brandOf(provider)?.name ?? provider;
  const isReady = answer.state === "ready";
  const note = isReady ? <small>{key ? "Uses your API key, billed per use" : "Runs on your own server"}</small> : <small className="provider-problem">{answer.reason}</small>;
  const [tone, status]: [Tone, string] = isStale ? ["quiet", "Not checked"] : !isReady ? ["bad", "Not working"] : inUse === provider ? ["good", "In use"] : ["good", "Ready"];
  return (
    <ProviderRow
      provider={provider} name={name} note={note} tone={tone} status={status}
      action={isReady && !isStale && model && inUse !== provider && <UseButton provider={provider} name={name} onUse={() => onUse(provider)} />}
    />
  );
}

function ApiKey({ overview }: { overview: Overview }) {
  const [picked, setPicked] = useState<BrandId | null>(null);
  const keyed = keyBrands.flatMap((brand) => {
    const entry = overview.api?.find(({ provider }) => provider === brand.id);
    return entry?.key ? [{ brand, status: entry.key, problem: entry.problem, refused: entry.modelsProblem }] : [];
  });
  const wanted = picked ?? overview.configured.provider;
  const shown = keyed.find(({ brand }) => brand.id === wanted) ?? keyed[0];
  if (!shown) return <p>{build.simulated ? "The browser preview saves no keys." : "The background service on this computer is too old to save keys. Update Skydocked, then choose Check again."}</p>;
  const { refused, ...form } = shown;
  const named = overview.accounts?.find((each) => each.provider === shown.brand.id && each.isDefault && each.id !== "primary");
  return (
    <>
      <p>You create an API key on the provider's website. The provider bills it per use, separately from a subscription such as ChatGPT Plus or Claude Pro.</p>
      {isHome && <p role="note">{HOME_KEYS}</p>}
      <div className="onboarding-brands" role="group" aria-label="API key provider">
        {keyed.map(({ brand }) => (
          <button className="pill is-quiet" aria-pressed={brand === shown.brand} key={brand.id} onClick={() => setPicked(brand.id)}>
            {brand.name}
          </button>
        ))}
      </div>
      {named
        ? <p>{shown.brand.name} uses the key of the account “{named.label}”. <button className="link-button" data-action="open-providers" onClick={() => openSettings("providers")}>Change accounts in Settings</button></p>
        : <ModelKeyForm {...form} key={form.brand.id} />}
      {refused && <p className="key-trouble" role="alert">{refused} Check the key, then paste it again.</p>}
    </>
  );
}

const InstallCommands = ({ missing }: { missing: readonly CliStatus[] }) => (
  <details className="onboarding-more">
    <summary>What does Set up do?</summary>
    <p>It adds the provider's own program to your user folder, then opens the sign-in page. These are the commands:</p>
    <ul>
      {missing.map(({ provider, name, install }) => install && <li key={provider}>{name}: <code>{install.command}</code></li>)}
    </ul>
  </details>
);

function Accounts({ inUse }: { inUse: string | null }) {
  const { overview, checking, isStale } = useLiveProviders();
  // An older agentd cannot set up Ollama. Its row then shows only a server that runs.
  const hasNoLocalAi = useLocalAi().trouble !== null;
  const use = (provider: string) => answerWith({ provider });
  if (!overview) return null;
  const clis = isHome ? [] : overview.cli;
  const setsUpOllama = !isHome && !hasNoLocalAi;
  const ollama = firstModelOf({ provider: "ollama" }, overview);
  const missing = clis.filter((cli) => !isUsable(cli) && cli.install);
  return (
    <>
      {isHome && overview.privateHomeCli && (
        <button className="link-button" data-action="open-providers" onClick={() => openSettings("providers")}>Manage subscriptions on your private server</button>
      )}
      <ul className="setting-card" aria-label="AI accounts">
        {clis.map((cli) => <CliEntry cli={cli} overview={overview} isStale={isStale} inUse={inUse} onUse={use} onTry={(model) => chooseModel(model, null)} checking={checking} key={cli.provider} />)}
        {setsUpOllama && <LocalAi isReady={Boolean(ollama)} inUse={inUse === "ollama"} onUse={(model) => answerWith({ provider: "ollama", ...(model && { model }) })} />}
        {overview.api?.filter(({ provider }) => !setsUpOllama || provider !== "ollama").map((api) => <ApiEntry api={api} overview={overview} isStale={isStale} inUse={inUse} onUse={use} key={api.provider} />)}
      </ul>
      {missing.length > 0 && <InstallCommands missing={missing} />}
      <details className="onboarding-more" open={isHome || undefined}>
        <summary>Use an API key instead</summary>
        <ApiKey overview={overview} />
      </details>
    </>
  );
}

interface Notice {
  readonly tone: Tone;
  readonly title: string;
  readonly text: string;
  readonly detail?: string;
}

function noticeOf(setup: Setup, botName: string, subscriptions: boolean): Notice {
  if (build.simulated) return { tone: "quiet", title: "Browser preview", text: "This preview simulates the answers. No model is connected." };
  switch (setup.state) {
    case "starting":
      return { tone: "wait", title: "Starting Skydocked", text: "The background service that runs your Bots is starting. The first start can take a minute." };
    case "checking":
      return { tone: "wait", title: "Checking your AI accounts", text: "Skydocked is looking for accounts that are already set up on this computer." };
    case "stopped":
      return {
        tone: "bad", title: "The background service is not running", detail: setup.reason,
        text: "Your Bots need it to answer. Skydocked keeps trying to start it. If this message stays, choose Quit Skydocked in the tray menu, then open Skydocked again.",
      };
    case "failed":
      return { tone: "bad", title: "Skydocked couldn't check your AI accounts", text: "Your accounts and settings are unchanged. Check again, or set up later.", detail: setup.reason };
    case "removed":
      return { tone: "bad", title: "This Bot's account was removed", text: "Choose Use next to another account, or connect a new one." };
    case "unconfirmed":
      return { tone: "quiet", title: "This account is not confirmed", text: `${setup.reason} You can start chatting to try it, or connect another account.` };
    case "needed":
      if (subscriptions) return { tone: "quiet", title: "Connect an AI account", text: "Connect a subscription on your server in Settings or add an API key." };
      return setup.signIn
        ? { tone: "quiet", title: "One step left", text: `${setup.signIn} is installed on this computer. Sign in to use it.` }
        : { tone: "quiet", title: "Connect an AI account", text: isHome ? "Your Bots answer through it. Add an API key." : "Your Bots answer through it. Use a Claude, ChatGPT or Grok subscription you already have, or an API key." };
    case "ready":
      return { tone: "good", title: "Ready to chat", text: `${botName} answers with this model.` };
  }
}

const CheckAgain = ({ look, checking }: { look: "pill is-quiet" | "link-button"; checking: boolean }) => (
  <button className={look} data-action="check-providers" disabled={checking} onClick={() => void providers.load()}>
    {checking ? "Checking" : "Check again"}
  </button>
);

function Status({ setup, botName, checking, overview }: { setup: Setup; botName: string; checking: boolean; overview: Overview | null }) {
  const { tone, title, text, detail } = noticeOf(setup, botName, !!overview?.privateHomeCli);
  return (
    <div className="onboarding-status" data-tone={tone} data-setup={setup.state}>
      <div role="status">
        <div className="onboarding-news" key={setup.state}>
          <b className={tone === "wait" ? "shimmer" : undefined}>{title}</b>
          <p>{text}</p>
        </div>
      </div>
      {setup.state === "ready" && <PickerTrigger look="c" />}
      {setup.state === "ready" && overview && <Picked provider={setup.provider} overview={overview} />}
      {(setup.state === "failed" || setup.state === "stopped") && <CheckAgain look="pill is-quiet" checking={checking} />}
      {detail && (
        <details className="onboarding-more">
          <summary>Technical details</summary>
          <code>{detail}</code>
        </details>
      )}
    </div>
  );
}

interface Words {
  /** Another kind of title fades in. The same kind only changes its words, such as while the user types a name. */
  readonly kind: string;
  readonly title: string;
  readonly text: string;
}

function wordsFor({ isNew, isAbout, isReady, you, bot }: { isNew: boolean; isAbout: boolean; isReady: boolean; you: string; bot: string }): Words {
  if (isAbout) {
    const text = `I'm ${bot || "your first Bot"}. Skip what you like, and change it later.`;
    return you ? { kind: "met", title: `Nice to meet you, ${you}`, text } : { kind: "welcome", title: "Welcome to Skydocked", text };
  }
  const text = `${bot || "Your Bot"} can help you plan, write and research${isHome ? "" : ", and can work with files on this computer"}.`;
  if (!isNew) return { kind: "welcome", title: "Welcome to Skydocked", text };
  const toYou = you && `, ${you}`;
  return isReady ? { kind: "set", title: `You're all set${toYou}`, text } : { kind: "next", title: `Almost there${toYou}`, text };
}

const useChief = () => useWorld(({ bots }) => bots.find(({ id }) => id === CHIEF_OF_STAFF.id)) ?? CHIEF_OF_STAFF;

export function Wizard({ isNew, onDemo, onDone }: { isNew: boolean; onDemo: () => void; onDone: () => void }) {
  const chief = useChief();
  const given = useStore(introduction, (now) => now);
  // Closing setup moves the names to where they belong, and the fading wizard still shows them.
  const [answers, setAnswers] = useState(given);
  if (!given.given && given !== answers) setAnswers(given);
  const [page, setPage] = useState<"about" | "accounts">(isNew && !answers.passed ? "about" : "accounts");
  const [hops, setHops] = useState(0);
  const [cheers, setCheers] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const isAbout = page === "about";
  useEffect(() => {
    if (!isAbout) heading.current?.focus();
  }, [isAbout]);

  const agentd = useAgentd();
  const { overview, checking, trouble, isStale } = useLiveProviders();
  const setup = setupOf({ agentd, overview, trouble, isStale, choice: useChoice() });
  const inUse = setup.state === "ready" ? setup.provider : null;
  const isReady = setup.state === "ready";
  const isBusy = Boolean(overview?.cli.some(({ login, install }) => login?.state === "pending" || install?.run?.state === "pending"));

  // An account that was ready before the user came is no news to somebody who only opened setup again.
  const wasReady = useRef(!isNew && isReady);
  useEffect(() => {
    if (isAbout) return;
    if (isReady && !wasReady.current) setCheers((count) => count + 1);
    wasReady.current = isReady;
  }, [isAbout, isReady]);

  const look = isNew ? { shape: answers.shape ?? chief.shape, color: answers.color ?? chief.color } : { shape: chief.shape, color: chief.color, ...(chief.photo && { photo: chief.photo }) };
  const bot = isNew ? wordsOf(answers.botName) : chief.name === CHIEF_OF_STAFF.name ? "" : chief.name;
  const { kind, title, text } = wordsFor({ isNew, isAbout, isReady, you: isNew ? wordsOf(answers.name) : "", bot });
  const progress = isAbout ? 1 / 3 : isReady ? 1 : 2 / 3;
  return (
    <div className="onboarding" data-page={page} data-new={isNew || undefined} style={cssVars({ "--tone": `var(--bot-${look.color})`, "--progress": String(progress) })}>
      {isNew && <span className="onboarding-progress" aria-hidden="true" />}
      <header>
        <Host look={look} mood={isAbout ? "idle" : moodOf(setup, isBusy)} hops={hops} cheers={cheers} />
        <div>
          <h2 ref={heading} tabIndex={-1}><span className="onboarding-title" key={kind}>{title}</span></h2>
          <p id="onboarding-lead">{text}</p>
        </div>
      </header>
      <div className="onboarding-body scrolls" key={page}>
        {isAbout ? (
          <About answers={answers} look={look} onLook={() => setHops(hops + 1)} onDone={() => { introduction.write({ passed: true }); setPage("accounts"); }} />
        ) : (
          <>
            <Status setup={setup} botName={bot || "Your Bot"} checking={checking} overview={overview} />
            <section className="providers" aria-busy={checking}>
              {overview && (
                <header>
                  <h3>AI accounts</h3>
                  {!trouble && <CheckAgain look="link-button" checking={checking} />}
                </header>
              )}
              <Accounts inUse={inUse} />
              {!build.simulated && !isHome && agentd.state === "connected" && <CommandCheck />}
              {build.desktopSettings && mode.kind === "local" && (
                <p className="onboarding-home">
                  Already have a Skydocked Cloud plan? <button className="link-button" data-action="open-home" onClick={() => openSettings("account", HOME)}>Sign in to Skydocked Home</button>
                </p>
              )}
            </section>
          </>
        )}
      </div>
      <footer>
        <button className="pill is-quiet" data-action="start-demo" onClick={onDemo}>Try the offline demo</button>
        {isAbout ? (
          <button className="pill is-solid" type="submit" form="about-you" data-action="onboarding-next">Continue</button>
        ) : (
          <>
            {isNew && <button className="pill is-quiet" data-action="onboarding-back" onClick={() => setPage("about")}>Back</button>}
            {/* It comes up where Continue was, so the second half of a double-click must not close setup. */}
            <button className={isReady ? "pill is-solid" : "pill is-quiet"} data-action="onboarding-done" onClick={({ detail }) => { if (detail < 2) onDone(); }}>
              {isReady || setup.state === "unconfirmed" ? "Start chatting" : "Set up later"}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
