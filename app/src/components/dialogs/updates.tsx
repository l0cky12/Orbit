import { useEffect } from "react";
import { isActive } from "../../core/routines";
import { desktop } from "../../native/desktop";
import build from "../../native/preview-guide.json";
import { guide, UpdateGuide } from "./update-guide";
import { useStore } from "../../lib/store";
import { shell, troubleOf, type ReleaseChannel, type UpdateProgress } from "../../native/bridge";
import { createUpdates, explain, type UpdateStep } from "../../native/updates";
import { openDialog, overlays, toast } from "../../ui/overlay-state";
import { uiStorage, useView, useWorld, view } from "../../ui/session";
import { overview } from "../recordings/state";
import { Fact, PickRow, Row, Section, ToggleRow, type Choice } from "./setting-rows";
import "./updates.css";

const windows = import.meta.env.VITE_WINDOWS_CHANNEL;
export const staged = Boolean(build.revision || windows);
const updates = createUpdates({
  service: shell,
  staged,
  fixedChannel: Boolean(windows),
  defaultChannel: windows === "nightly" || (build.revision && import.meta.env.VITE_RELEASE_CHANNEL !== "stable") ? "nightly" : "stable",
  storage: uiStorage,
  onTrouble: (trouble) => trouble === "unsaved" && toast("The update channel is not being saved"),
  troubleOf,
});

export const useUpdateAvailable = () => useStore(updates, ({ step }) => step.step === "available" || step.step === "ready");
export const openUpdates = () => openDialog({ className: "dialog-updates", title: "Updates", body: <div className="updates-body"><Updates dialog /></div> });

const CHANNEL_CHOICES: readonly Choice<ReleaseChannel>[] = [
  { value: "stable", label: "Stable" },
  { value: "nightly", label: "Nightly" },
];

export function runUpdates() {
  const automatic = () => view.get().prefs.autoUpdate && !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  const poll = () => {
    if (staged) void updates.check(automatic() ? "auto" : "restore");
  };
  let enabled = automatic();
  let channel = updates.get().channel;
  view.subscribe(() => {
    if (enabled === automatic()) return;
    enabled = automatic();
    poll();
  });
  updates.subscribe(() => {
    if (channel === updates.get().channel) return;
    channel = updates.get().channel;
    poll();
  });
  poll();
  window.setInterval(poll, 15 * 60 * 1000);
  window.addEventListener("online", poll);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });

  if (!build.revision || !guide.fresh) return;
  const show = () => {
    if (desktop.get().status?.agentd.state !== "connected" || overlays.get().dialogs.length) return;
    unwatch();
    unlisten();
    guide.remember();
    if (guide.changes.length) openUpdates();
  };
  const unwatch = desktop.subscribe(show);
  const unlisten = overlays.subscribe(show);
  show();
}

const percentOf = ({ done, total }: UpdateProgress) => (total ? Math.min(100, Math.round((done / total) * 100)) : null);

function Status({ step, channel }: { step: UpdateStep; channel: ReleaseChannel }) {
  const call = useView((v) => v.voiceChat !== null || v.recording !== null);
  const working = useWorld((world) => Object.values(world.status).some(({ state }) => ["thinking", "working", "speaking"].includes(state)) || world.runs.some(isActive));
  const recording = overview.useValue((value) => value?.active != null || (value?.history.some(({ state }) => state === "writing") ?? false));
  const busy = call || working || recording;
  const check = (label: string) => (
    <button className="pill is-quiet" data-action="check-for-update" disabled={step.step === "checking"} onClick={() => void updates.check()}>
      {label}
    </button>
  );
  switch (step.step) {
    case "idle":
      return <Row label="Check for updates">{check("Check")}</Row>;
    case "checking":
      return <Row label="Checking for updates…">{check("Check")}</Row>;
    case "current":
      return <Row label="Skydocked is up to date" note={`No newer ${channel} release`}>{check("Check again")}</Row>;
    case "ready":
      return <>
        <Row label={`Skydocked ${step.offer.version} is ready`} note={busy ? "Finish active calls, recordings and bot work before restarting." : "Downloaded and verified. Restart when you’re ready."}>
          <button className="pill is-solid" disabled={busy} onClick={() => void updates.install()}>Restart to update</button>
        </Row>
        <div className="update-notes"><b>What’s new</b><pre>{step.offer.notes}</pre></div>
        {step.warning && <p className="update-trouble">{explain(step.warning, channel)}</p>}
        {step.newer ? <Row label={`Newer update ${step.newer.version}`}><button className="pill is-quiet" onClick={() => void updates.download()}>Get latest</button></Row>
          : <Row label="Look for a newer update">{check("Check now")}</Row>}
      </>;
    case "available":
      return (
        <>
          <Row label={`Skydocked ${step.offer.version} is available`} note={step.offer.date ? `Released ${step.offer.date.slice(0, 10)}` : undefined}>
            {staged ? <button className="pill is-solid" onClick={() => void updates.download()}>Download</button> :
            <button className="pill is-solid" data-action="install-update" disabled={busy} onClick={() => void updates.install()}>
              Update and restart
            </button>}
          </Row>
          <div className="update-notes">
            <b>What's new</b>
            <pre>{step.offer.notes.trim() || "This release has no notes."}</pre>
          </div>
        </>
      );
    case "downloading":
    case "installing": {
      const percent = step.progress && percentOf(step.progress);
      if (staged && step.step === "installing") return <Row label="Verifying and restarting…" />;
      const downloading = step.step === "downloading";
      return (
        <Row label={`${downloading ? "Downloading" : "Installing"} Skydocked ${step.offer.version}`} note={percent === null ? "Downloading" : downloading ? `Downloaded ${percent}%. You choose when to restart.` : `Downloaded ${percent}%. Skydocked restarts when it is done.`}>
          <div className="meter update-meter" role="progressbar" aria-label="Download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
            <i style={{ width: `${percent ?? 0}%` }} />
          </div>
        </Row>
      );
    }
    case "failed":
      return (
        <>
          <Row label="Check for updates">{check("Check again")}</Row>
          <p className="update-trouble" role="alert">{explain(step.problem, channel)}</p>
        </>
      );
  }
}

export function Updates({ dialog = false }: { dialog?: boolean }) {
  const { channel, version, step } = useStore(updates, (state) => state);
  useEffect(() => void updates.load(), []);
  return (
    <Section {...(!dialog && { title: "Updates" })}>
      <Fact label="Installed version" value={version ?? ""} />
      {build.revision && <Fact label="Revision" value={build.revision.slice(0, 8)} />}
      {windows ? <Fact label="Channel" value={channel === "stable" ? "Stable" : "Nightly"} /> : <PickRow
        label="Channel" name="update-channel" note="Nightly includes early changes. Switching to Stable waits for a newer stable version." choices={CHANNEL_CHOICES} value={channel}
        onPick={(picked) => updates.choose(picked)}
      />}
      {staged && <ToggleRow label="Download updates automatically" name="autoUpdate" note="Checks every 15 minutes while open. You choose when to restart." />}
      <Status step={step} channel={channel} />
      <UpdateGuide />
    </Section>
  );
}
