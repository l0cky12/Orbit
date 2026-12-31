import { useEffect, useRef, useState } from "react";
import { gigabytes, type LocalAi as View, type LocalAiRun } from "../../core/local-ai";
import { troubleOf } from "../../native/bridge";
import { localAi, setUpLocalAi, useLocalAi } from "../../ui/local-ai";
import { toast } from "../../ui/overlay-state";
import { ProviderRow, type Tone } from "../dialogs/provider-row";

const POLL_MS = 1000;

function chipOf({ run, server }: View, isReady: boolean, inUse: boolean): [Tone, string] {
  if (run?.state === "pending") return ["wait", run.step === "sign_in" ? "Signing in" : "Setting up"];
  if (inUse) return ["good", "In use"];
  if (isReady) return ["good", "Ready"];
  if (run?.state === "failed") return ["bad", "Not set up"];
  if (run?.state === "unfit") return ["quiet", "Not suitable"];
  if (run?.state === "too_slow") return ["quiet", "Too slow here"];
  return ["quiet", server === "missing" ? "Not installed" : "Not set up"];
}

function stepOf({ step, model, received, total }: LocalAiRun): string {
  const amount = total ? ` ${gigabytes(received)} of ${gigabytes(total)}` : "";
  switch (step) {
    case "install": return `Downloading Ollama.${amount}`;
    case "start": return "Starting Ollama.";
    case "sign_in": return "Open the sign-in page of Ollama and connect this computer.";
    case "download": return `Downloading ${model ?? "the model"}.${amount}`;
    case "try": return "Trying the model with a small task. This can take a few minutes.";
  }
}

const minutes = (seconds: number) => (seconds < 90 ? `about ${seconds} seconds` : `about ${Math.round(seconds / 60)} minutes`);

function endOf({ state, error, waitSeconds }: LocalAiRun): string | null {
  switch (state) {
    case "failed": return error ?? "The setup failed.";
    case "cancelled": return "Setup cancelled.";
    case "too_slow":
      return `No model here is quick enough for a Bot${waitSeconds ? `. The first answer of a chat would take ${minutes(waitSeconds)}` : ""}. Use one of the accounts above, or Ollama's cloud.`;
    case "unfit": return "The models that fit this computer can't use a Bot's tools well enough. Use one of the accounts above, or Ollama's cloud.";
    default: return null;
  }
}

function Progress({ run }: { run: LocalAiRun }) {
  const { received, total, signInUrl } = run;
  return (
    <div className="login-panel">
      <p role="status">{stepOf(run)}</p>
      {total ? <progress aria-label="Download" value={received} max={total} /> : null}
      {signInUrl && <div className="login-actions"><a className="pill is-solid" href={signInUrl} target="_blank" rel="noreferrer noopener">Open sign-in page</a></div>}
    </div>
  );
}

/** What a click will download, and an honest word about a computer that is too slow. */
function Offer({ view, onStart, onClose }: { view: View; onStart: (cloud: boolean) => void; onClose: () => void }) {
  const { model, isSlow, download, hasRoom, gpu, memory } = view;
  const size = download === null ? "a few gigabytes" : gigabytes(download);
  const panel = useRef<HTMLDivElement>(null);
  // Ollama is the last row, so its buttons would open below the edge of the wizard.
  useEffect(() => void panel.current?.scrollIntoView({ block: "nearest" }), []);
  return (
    <div className="login-panel" data-local-ai="offer" ref={panel}>
      {model ? (
        <>
          <p>
            {isSlow
              ? `This computer has no graphics card that a model can use. ${model} may take minutes for each answer. Skydocked tries it and tells you.`
              : `${model} fits ${gpu?.name ?? "this computer"}. It runs here, so it needs no plan and nobody bills you.`}
          </p>
          {download !== 0 && <p>{hasRoom ? `Skydocked downloads ${size}.` : `This needs a download of ${size}, and there is not enough free disk space.`}</p>}
        </>
      ) : <p>With {gigabytes(memory)} of memory, this computer can't run a model that is good enough for a Bot.</p>}
      <div className="login-actions">
        {model && hasRoom && <button className={isSlow ? "pill is-quiet" : "pill is-solid"} data-action="local-ai-start" onClick={() => onStart(false)}>{isSlow ? "Try it anyway" : download ? "Download and set up" : "Set up"}</button>}
        <button className={isSlow || !model ? "pill is-solid" : "pill is-quiet"} data-action="local-ai-cloud" onClick={() => onStart(true)}>Use Ollama&apos;s cloud</button>
        <button className="pill is-quiet" onClick={onClose}>Not now</button>
      </div>
      <p>The cloud needs a paid Ollama plan. Its models run on Ollama&apos;s computers.</p>
    </div>
  );
}

export function LocalAi({ isReady, inUse, onUse }: { isReady: boolean; inUse: boolean; onUse: (model: string | null) => void }) {
  const { view, trouble } = useLocalAi();
  const [isOpen, setOpen] = useState(false);
  const isPending = view?.run?.state === "pending";
  useEffect(() => void localAi.load(), []);
  useEffect(() => {
    if (!isPending) return;
    const timer = window.setInterval(() => void localAi.load(), POLL_MS);
    return () => clearInterval(timer);
  }, [isPending]);
  // An older agentd knows nothing about local AI. The API rows still show an Ollama that runs.
  if (!view) return trouble ? null : <ProviderRow provider="ollama" name="Ollama" note={<small>Runs on this computer</small>} tone="wait" status="Checking" />;

  const request = (work: Promise<unknown>) => void work.catch((error: unknown) => toast(troubleOf(error)));
  const start = (cloud: boolean) => {
    setOpen(false);
    request(setUpLocalAi(cloud));
  };
  const [tone, status] = chipOf(view, isReady, inUse);
  const ending = view.run && endOf(view.run);
  const action = isPending ? <button className="pill is-quiet" aria-label="Cancel: Ollama" onClick={() => request(localAi.cancel())}>Cancel</button>
    : isReady ? !inUse && <button className="pill is-quiet" data-use="ollama" aria-label="Use Ollama" onClick={() => onUse(view.ready)}>Use</button>
    : <button className="pill is-quiet" aria-expanded={isOpen} aria-label="Set up: Ollama" onClick={() => setOpen(!isOpen)}>{ending ? "Try again" : "Set up"}</button>;
  return (
    <ProviderRow provider="ollama" name="Ollama" note={<small>Runs on this computer, without a plan</small>} tone={tone} status={status} action={action}>
      {isPending && view.run && <Progress run={view.run} />}
      {!isPending && !isOpen && ending && <p className="login-panel" role="status" data-state={view.run?.state}>{ending}</p>}
      {isOpen && !isPending && <Offer view={view} onStart={start} onClose={() => setOpen(false)} />}
    </ProviderRow>
  );
}
