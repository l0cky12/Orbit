import { useEffect } from "react";
import { OFFLINE_NOTE } from "../../core/activity";
import { CHIEF_OF_STAFF } from "../../core/fresh";
import { isDemo, isNative } from "../../native/bridge";
import { useIsReachable } from "../../native/desktop";
import { focusComposer } from "../../ui/actions";
import { closeDialog, openDialog, overlays } from "../../ui/overlay-state";
import { interview, useQuestion } from "../../ui/interview";
import { params, showsSample } from "../../ui/params";
import { hadSavedData, hasChief, uiStorage, useItems } from "../../ui/session";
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
    label: "Set up Skydocked",
    body: <Wizard onDemo={startDemo} onDone={startChat} />,
    onClose: firstRun.complete,
    staysOpen: true,
  });
}

/** Quick Chat can write to the Chief of Staff during the interview. From then on, typed text is meant for that conversation. */
function useInterviewEnd() {
  const hasMessages = useItems(CHIEF_OF_STAFF.id).some(({ id }) => id !== OFFLINE_NOTE);
  const isAsking = useQuestion(CHIEF_OF_STAFF.id) !== null;
  useEffect(() => {
    if (hasMessages) interview.end();
  }, [hasMessages, isAsking]);
}

/** Only the desktop app opens the wizard by itself, because the browser preview has nothing to set up. */
export function Onboarding() {
  const reachable = useIsReachable();
  useInterviewEnd();
  useEffect(() => {
    const isFirstRun = isNative && firstRun.begin();
    const isNew = isNative ? isFirstRun : !hadSavedData;
    if (isNew && !showsSample && hasChief()) interview.start();
    if (!params.onboarding && !isFirstRun) return;
    const timer = setTimeout(openOnboarding);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (reachable && !showsSample && hasChief()) void interview.resume();
  }, [reachable]);
  if (!isDemo) return null;
  return (
    <div className="demo-bar" role="note">
      Offline demo
      <button className="link-button" data-action="leave-demo" onClick={() => location.assign("?onboarding")}>Set up Skydocked</button>
    </div>
  );
}
