import { useEffect } from "react";
import { OFFLINE_NOTE } from "../../core/activity";
import { CHIEF_OF_STAFF } from "../../core/fresh";
import { isDemo, isNative } from "../../native/bridge";
import { useIsReachable } from "../../native/desktop";
import { focusComposer } from "../../ui/actions";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { interview, useQuestion } from "../../ui/interview";
import { introduce, introduction } from "../../ui/introduction";
import { params, showsSample } from "../../ui/params";
import { hadSavedData, hasChief, mode, uiStorage, useItems } from "../../ui/session";
import { createFirstRun } from "./first-run";
import "./onboarding.css";
import { Wizard } from "./Wizard";

const CLASS = "dialog-onboarding";
const firstRun = createFirstRun({ storage: uiStorage, hasSavedData: hadSavedData });

function startChat() {
  closeDialog();
  focusComposer();
}

/* A look at the demo is not a setup, so the next launch shows the wizard again. The timer lets a queued save leave this page first. */
function startDemo() {
  if (!isNative) return startChat();
  setTimeout(() => location.assign("?demo"));
}

/**
 * Opens the setup wizard, at the first launch or again at any time. `asks` adds the questions about the user and their Bot.
 * `greets` is for a new user. The first words are spoken by a screen reader, so they wait until the wizard no longer covers the chat.
 */
export function openOnboarding({ asks = false, greets = false }: { asks?: boolean; greets?: boolean } = {}) {
  if (document.querySelector(`.${CLASS}[open]`)) return;
  openDialog({
    className: CLASS,
    label: "Set up Skydocked",
    body: <Wizard isNew={asks} onDemo={startDemo} onDone={startChat} />,
    onClose() {
      const isMet = greets && introduce();
      firstRun.complete();
      if (greets && !isMet) interview.start();
    },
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
    const canMeet = !showsSample && hasChief();
    if (!params.onboarding && !isFirstRun) {
      if (canMeet && !introduce() && isNew) interview.start();
      return;
    }
    const greets = isNew && canMeet;
    // The Bots of Skydocked Home come from another computer, where they may already have a name.
    const timer = setTimeout(openOnboarding, 0, { greets, asks: greets && mode.kind !== "home" && !introduction.get().given });
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!reachable || showsSample || !hasChief()) return;
    void interview.resume();
    void introduction.settle();
  }, [reachable]);
  if (!isDemo) return null;
  return (
    <div className="demo-bar" role="note">
      Offline demo
      <button className="link-button" data-action="leave-demo" onClick={() => location.assign("?onboarding")}>Set up Skydocked</button>
    </div>
  );
}
