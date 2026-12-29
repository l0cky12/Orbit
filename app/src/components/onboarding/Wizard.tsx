import { useEffect, useRef, useState, type ReactNode } from "react";
import { brandOf, currentOf, modelsOf, type BrandId, type Model } from "../../core/providers/catalog";
import type { CliStatus, Overview } from "../../core/providers/types";
import { isWindows, type AgentdState } from "../../native/bridge";
import { useDesktopStatus } from "../../native/desktop";
import { copyText } from "../../ui/actions";
import { build } from "../../ui/build";
import { chooseModel, providers, useChoice } from "../../ui/models";
import { mode } from "../../ui/session";
import { openSettings } from "../dialogs/settings";
import { CliRow } from "../dialogs/provider-cli";
import { keyBrands, ModelKeyForm } from "../dialogs/provider-keys";
import { Chip, ProviderRow, type Tone } from "../dialogs/provider-row";
import { useLiveProviders } from "../dialogs/providers";
import { PickerTrigger } from "../models/PickerTrigger";
import { firstModelOf, readinessOf, type Readiness } from "../../core/providers/readiness";

const SANDBOX_TEST = "bwrap --ro-bind / / --unshare-all true && echo Sandbox ready";

interface UseRowProps {
  provider: string;
  name: string;
  note: string;
  status: string;
  onUse: () => void;
}

const UseRow = ({ provider, name, note, status, onUse }: UseRowProps) => (
  <ProviderRow
    provider={provider}
    name={name}
    note={<small>{note}</small>}
    tone="good"
    status={status}
    action={<button className="pill is-solid" data-use={provider} aria-label={`Use ${name}`} onClick={onUse}>Use</button>}
  />
);

function CliEntry({ cli, overview, onUse }: { cli: CliStatus; overview: Overview; onUse: (model: Model) => void }) {
  const model = firstModelOf(cli, overview);
  if (!model || cli.login?.state === "pending") return <CliRow cli={cli} />;
  return <UseRow provider={cli.provider} name={cli.name} note={`Starts with ${model.name}`} status="Signed in" onUse={() => onUse(model)} />;
}

function ConfiguredEntry({ overview, onUse }: { overview: Overview; onUse: (model: Model) => void }) {
  const { provider } = overview.configured;
  const model = modelsOf(overview).find(({ isConfigured }) => isConfigured);
  const isCli = overview.cli.some((cli) => cli.provider === provider);
  if (!model || isCli || readinessOf(provider, overview).state !== "ready") return null;
  return <UseRow provider={provider} name={brandOf(provider)?.name ?? provider} note={model.name} status="Ready" onUse={() => onUse(model)} />;
}

function ApiKey({ overview }: { overview: Overview }) {
  const [picked, setPicked] = useState<BrandId | null>(null);
  const keyed = keyBrands.flatMap((brand) => {
    const entry = overview.api?.find(({ provider }) => provider === brand.id);
    return entry?.key ? [{ brand, status: entry.key, problem: entry.problem }] : [];
  });
  const wanted = picked ?? overview.configured.provider;
  const shown = keyed.find(({ brand }) => brand.id === wanted) ?? keyed[0];
  if (!shown) return <p>{build.simulated ? "The browser preview saves no keys." : "This agentd can't save keys. Update it and check again."}</p>;
  return (
    <>
      <div className="onboarding-brands" role="group" aria-label="API key provider">
        {keyed.map(({ brand }) => (
          <button className="pill is-quiet" aria-pressed={brand === shown.brand} key={brand.id} onClick={() => setPicked(brand.id)}>
            {brand.name}
          </button>
        ))}
      </div>
      <ModelKeyForm {...shown} key={shown.brand.id} />
    </>
  );
}

function Connect({ onNext }: { onNext: () => void }) {
  const { overview, checking, trouble } = useLiveProviders();
  const use = (model: Model) => {
    chooseModel(model, null);
    onNext();
  };
  return (
    <div className="providers" aria-busy={checking}>
      <header>
        <h3>Use a plan you already have</h3>
        <button className="link-button" data-action="check-providers" disabled={checking} onClick={() => void providers.load()}>
          {checking ? "Checking" : "Check again"}
        </button>
      </header>
      {trouble && <p className="providers-trouble" role="alert">{trouble}</p>}
      {!overview && !trouble && <p role="status">Looking for CLIs on this computer</p>}
      {overview && (
        <>
          <ul className="setting-card">
            <ConfiguredEntry overview={overview} onUse={use} />
            {(mode.kind === "home" ? [] : overview.cli).map((cli) => <CliEntry cli={cli} overview={overview} onUse={use} key={cli.provider} />)}
          </ul>
          <details className="onboarding-key">
            <summary>Use an API key instead</summary>
            <ApiKey overview={overview} />
          </details>
        </>
      )}
    </div>
  );
}

function agentdRow(agentd: AgentdState): [tone: Tone, status: string, note: string] {
  switch (agentd.state) {
    case "connected":
      return ["good", "Connected", "Your conversations run here, on this computer."];
    case "unavailable":
      return ["quiet", "Not connected", agentd.reason];
    case "connecting":
      return ["wait", "Connecting", "Skydocked is looking for agentd."];
  }
}

const CHECKED = {
  ready: ["good", "Ready"],
  missing: ["quiet", "Not ready"],
  unknown: ["quiet", "Not confirmed"],
} satisfies Record<Readiness["state"], [Tone, string]>;

const CheckRow = ({ id, label, tone, status, children }: { id: string; label: string; tone: Tone; status: string; children: ReactNode }) => (
  <li className="provider" data-check={id}>
    <div className="setting-row">
      <span>
        <b>{label}</b>
      </span>
      <Chip tone={tone}>{status}</Chip>
    </div>
    <div className="onboarding-note">{children}</div>
  </li>
);

function Check() {
  const { overview, trouble } = useLiveProviders();
  const current = currentOf(useChoice(), overview);
  const readiness: Readiness = overview && current
    ? readinessOf(current.provider, overview)
    : { state: "unknown", reason: trouble ?? "Asking agentd about your providers." };
  const [tone, status] = CHECKED[readiness.state];
  const desktop = useDesktopStatus();
  const [agentdTone, agentdStatus, agentdNote] = agentdRow(desktop?.agentd ?? { state: "connecting" });
  return (
    <div className="providers">
      <ul className="setting-card">
        <CheckRow id="model" label="Model" tone={tone} status={status}>
          <PickerTrigger look="c" />
          {readiness.state !== "ready" && <p>{readiness.reason}</p>}
        </CheckRow>
        {build.simulated ? (
          <CheckRow id="agentd" label="agentd" tone="quiet" status="Simulated"><p>This preview answers by itself and runs no commands.</p></CheckRow>
        ) : (
          <>
            <CheckRow id="agentd" label="agentd" tone={agentdTone} status={agentdStatus}><p>{agentdNote}</p></CheckRow>
            {isWindows() ? (
              <CheckRow id="sandbox" label="Command sandbox" tone="quiet" status="Built in">
                <p>Bots run commands only inside a Windows AppContainer, which comes with Skydocked. They can change files in the workspace and nowhere else.</p>
              </CheckRow>
            ) : (
              <CheckRow id="sandbox" label="Command sandbox" tone="quiet" status="Not reported">
                <p>
                  Bots run commands only inside bubblewrap. agentd doesn't tell Skydocked whether it works, so test it in a terminal.
                  If the test fails, install the <code>bubblewrap</code> package and restart agentd. Chat works without it.
                </p>
                <code className="onboarding-command">{SANDBOX_TEST}</code>
                <button className="link-button" onClick={() => void copyText(SANDBOX_TEST, "Copied sandbox test")}>Copy test</button>
              </CheckRow>
            )}
          </>
        )}
      </ul>
    </div>
  );
}

const STEPS = {
  connect: { title: "Welcome to Skydocked", text: "Connect a model to start chatting, or look around in the offline demo first." },
  check: { title: "Check your setup", text: "Here is what your Bots will use." },
};

export function Wizard({ onDemo, onDone }: { onDemo: () => void; onDone: () => void }) {
  const [step, setStep] = useState<keyof typeof STEPS>("connect");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [step]);
  const { title, text } = STEPS[step];
  return (
    <div className="onboarding" data-step={step}>
      <header>
        <h2 ref={heading} tabIndex={-1}><span className="skydocked-mark" aria-hidden="true" />{title}</h2>
        <p>{text}</p>
        {step === "connect" && build.desktopSettings && mode.kind === "local" && (
          <p>
            Already have a Skydocked Cloud plan? <button className="link-button" onClick={() => openSettings("home")}>Sign in to Skydocked Home</button> to
            use a shared workspace on all your devices.
          </p>
        )}
      </header>
      <div className="onboarding-body scrolls">
        {step === "connect" ? <Connect onNext={() => setStep("check")} /> : <Check />}
      </div>
      <footer>
        <button className="pill is-quiet" data-action="start-demo" onClick={onDemo}>Try the offline demo</button>
        {step === "connect" ? (
          <button className="pill is-quiet" data-action="onboarding-next" onClick={() => setStep("check")}>Continue</button>
        ) : (
          <>
            <button className="pill is-quiet" data-action="onboarding-back" onClick={() => setStep("connect")}>Back</button>
            <button className="pill is-solid" data-action="onboarding-done" onClick={onDone}>Start chatting</button>
          </>
        )}
      </footer>
    </div>
  );
}
