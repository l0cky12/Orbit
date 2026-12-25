import { useEffect, useRef } from "react";
import { currentOf } from "../../core/providers/catalog";
import { isDemo, isNative } from "../../native/bridge";
import { useIsReachable } from "../../native/desktop";
import { focusComposer } from "../../ui/actions";
import { closeDialog, openDialog, overlays } from "../../ui/overlay-state";
import { interview } from "../../ui/interview";
import { chooseModel, useChoice, useProviders } from "../../ui/models";
import { params, showsSample } from "../../ui/params";
import { hadSavedData, hasChief, uiStorage } from "../../ui/session";
import { createFirstRun } from "./first-run";
import "./onboarding.css";
import { firstModelOf, readinessOf } from "./readiness";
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

/** A new Orbit uses a signed-in CLI by itself. That happens once, so a model that the user picks later stays. */
function useFirstModel() {
  const { overview } = useProviders();
  const choice = useChoice();
  const isDone = useRef(false);
  useEffect(() => {
    if (choice) isDone.current = true;
    if (!isNative || isDone.current || !overview || !hasChief()) return;
    const current = currentOf(choice, overview);
    if (current && readinessOf(current.provider, overview).state === "ready") return;
    const model = overview.cli.flatMap((cli) => firstModelOf(cli, overview) ?? [])[0];
    if (model) chooseModel(model, null);
  }, [overview, choice]);
}

/** Only the desktop app opens the wizard by itself, because the browser preview has nothing to set up. */
export function Onboarding() {
  const reachable = useIsReachable();
  useFirstModel();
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
      <button className="link-button" data-action="leave-demo" onClick={() => location.assign("?onboarding")}>Set up Orbit</button>
    </div>
  );
}
