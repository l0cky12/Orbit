import { useEffect } from "react";
import { useStore } from "../../lib/store";
import { shell, troubleOf, type ReleaseChannel, type UpdateProgress } from "../../native/bridge";
import { createUpdates, explain, type UpdateStep } from "../../native/updates";
import { openDialog, toast } from "../../ui/overlay-state";
import { uiStorage } from "../../ui/session";
import { Fact, PickRow, Row, Section, type Choice } from "./setting-rows";
import "./updates.css";

const updates = createUpdates({
  service: shell,
  storage: uiStorage,
  onTrouble: (trouble) => trouble === "unsaved" && toast("The update channel is not being saved"),
  troubleOf,
});

export const useUpdateAvailable = () => useStore(updates, ({ step }) => step.step === "available");
export const openUpdates = () => openDialog({ label: "Updates", body: <Updates /> });

const CHANNEL_CHOICES: readonly Choice<ReleaseChannel>[] = [
  { value: "stable", label: "Stable" },
  { value: "nightly", label: "Nightly" },
];

const percentOf = ({ done, total }: UpdateProgress) => (total ? Math.min(100, Math.round((done / total) * 100)) : null);

function Status({ step, channel }: { step: UpdateStep; channel: ReleaseChannel }) {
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
    case "available":
      return (
        <>
          <Row label={`Skydocked ${step.offer.version} is available`} note={step.offer.date ? `Released ${step.offer.date.slice(0, 10)}` : undefined}>
            <button className="pill is-solid" data-action="install-update" onClick={() => void updates.install()}>
              Update and restart
            </button>
          </Row>
          <div className="update-notes">
            <b>What's new</b>
            <pre>{step.offer.notes.trim() || "This release has no notes."}</pre>
          </div>
        </>
      );
    case "installing": {
      const percent = step.progress && percentOf(step.progress);
      return (
        <Row label={`Installing Skydocked ${step.offer.version}`} note={percent === null ? "Downloading" : `Downloaded ${percent}%. Skydocked restarts when it is done.`}>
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

export function Updates() {
  const { channel, version, step } = useStore(updates, (state) => state);
  useEffect(() => void updates.load(), []);
  return (
    <Section title="Updates">
      <Fact label="Installed version" value={version ?? ""} />
      <PickRow
        label="Channel" name="update-channel" note="Nightly gets each day's build first, and may break" choices={CHANNEL_CHOICES} value={channel}
        onPick={(picked) => updates.choose(picked)}
      />
      <Status step={step} channel={channel} />
    </Section>
  );
}
