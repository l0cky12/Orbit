import "./ui/splash";
import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { runUpdates } from "./components/dialogs/updates";
import { runRecorder } from "./components/recordings/recorder";
import { runReminders } from "./components/reminders/client";
import { followPointer } from "./components/Avatar";
import { openPointAndChat, PointAndChatWindow } from "./components/point-and-chat/window";
import { attachInspector } from "./inspect";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/brand.css";
import "./styles/splash.css";
import "./styles/avatar.css";
import "./styles/sidebar.css";
import "./styles/chat.css";
import "./styles/call.css";
import "./styles/details.css";
import "./styles/overlays.css";
import "./styles/dialogs.css";
import "./styles/routines.css";
import "./styles/responsive.css";
import "./styles/bot-chat.css";
import "./styles/app.css";
import "./styles/quick.css";
import "./styles/models.css";
import "./components/point-and-chat/point-and-chat.css";
import { isNative, shell } from "./native/bridge";
import { runMainWindow } from "./native/desktop";
import { followDebug, watchErrors } from "./native/log";
import { watchTemplates } from "./native/templates";
import { QuickChat } from "./native/QuickChat";
import { onQuickKeyDown, quickLayout, runQuickChat } from "./native/quick-chat";
import { keepCallsReady } from "./ui/call-line";
import { onKeyDown, stopOnEscape } from "./ui/keyboard";
import { params } from "./ui/params";
import { watchRunResults } from "./ui/routine-results";
import { mode, start } from "./ui/session";

const page = document.documentElement;
page.toggleAttribute("data-frozen", params.frozen);
if (params.layout) page.dataset.layout = params.layout;

const isQuickChat = isNative && quickLayout !== undefined;

const isPointAndChat = params.point !== null;

if (!isNative) attachInspector();
else {
  watchErrors();
  if (!isQuickChat && !isPointAndChat) void shell.debugLogging().then(followDebug, () => {});
}
if (isPointAndChat) void openPointAndChat();
else if (mode.kind !== "error") {
  if (!isQuickChat) document.addEventListener("keydown", stopOnEscape, true);
  document.addEventListener("keydown", isQuickChat ? onQuickKeyDown : onKeyDown);
  document.addEventListener("pointermove", followPointer);
  const started = start();
  if (isQuickChat) void runQuickChat(started);
  else if (isNative) {
    void runMainWindow(started);
    void started.then(runReminders);
    void started.then(runRecorder);
    void started.then(watchTemplates);
    void started.then(keepCallsReady);
    void started.then(runUpdates);
  } else watchRunResults();
}

function Root() {
  if (isPointAndChat) return <PointAndChatWindow />;
  return isQuickChat ? <App Content={QuickChat} /> : <App />;
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
flushSync(() => createRoot(root).render(<StrictMode><Root /></StrictMode>));
