import { useEffect } from "react";
import { isDemo, isNative } from "../../native/bridge";
import { focusComposer } from "../../ui/actions";
import { closeDialog, openDialog, overlays } from "../../ui/overlay-state";
import { interview } from "../../ui/interview";
import { params, showsSample } from "../../ui/params";
import { hadSavedData, hasChief, uiStorage } from "../../ui/session";
import { createFirstRun } from "./first-run";
import "./onboarding.css";
import { Wizard } from "./Wizard";

const CLASS = "dialog-onboarding";
const firstRun = createFirstRun({ storage: uiStorage, hasSavedData: hadSavedData });

function startChat() {
  closeDialog();
  focusComposer();
}

/* The timer lets the queued save leave this page before the next one replaces it. */
function startDemo() {
  if (!isNative) return startChat();
  firstRun.complete();
  setTimeout(() => location.assign("?demo"));
}

/** Opens the setup wizard again at any time, for example from a menu or a settings row. */
export function openOnboarding() {
  if (overlays.get().dialogs.some(({ className }) => className === CLASS)) return;
  openDialog({
    className: CLASS,
    label: "Set up Orbit",
    body: <Wizard onDemo={startDemo} onDone={startChat} />,
    onClose: firstRun.complete,
  });
}

/** Only the desktop app opens the wizard by itself, because the browser preview has nothing to set up. */
export function Onboarding() {
  useEffect(() => {
    const isFirstRun = isNative && firstRun.begin();
    if (!showsSample && hasChief()) interview.begin(isNative ? isFirstRun : !hadSavedData);
    if (!params.onboarding && !isFirstRun) return;
    const timer = setTimeout(openOnboarding);
    return () => clearTimeout(timer);
  }, []);
  if (!isDemo) return null;
  return (
    <div className="demo-bar" role="note">
      Offline demo
      <button className="link-button" data-action="leave-demo" onClick={() => location.assign("?onboarding")}>Set up Orbit</button>
    </div>
  );
}
