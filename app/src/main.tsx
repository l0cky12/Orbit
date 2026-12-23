import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { followPointer } from "./components/Avatar";
import { attachInspector } from "./inspect";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/avatar.css";
import "./styles/sidebar.css";
import "./styles/chat.css";
import "./styles/details.css";
import "./styles/overlays.css";
import "./styles/dialogs.css";
import "./styles/routines.css";
import "./styles/responsive.css";
import "./styles/app.css";
import "./styles/quick.css";
import "./styles/models.css";
import { isNative } from "./native/bridge";
import { runMainWindow } from "./native/desktop";
import { QuickChat } from "./native/QuickChat";
import { onQuickKeyDown, quickLayout, runQuickChat } from "./native/quick-chat";
import { onKeyDown } from "./ui/keyboard";
import { params } from "./ui/params";
import { start } from "./ui/session";

const page = document.documentElement;
page.toggleAttribute("data-frozen", params.frozen);
if (params.layout) page.dataset.layout = params.layout;

const isQuickChat = isNative && quickLayout !== undefined;

document.addEventListener("keydown", isQuickChat ? onQuickKeyDown : onKeyDown);
document.addEventListener("pointermove", followPointer);
if (!isNative) attachInspector();
const started = start();
if (isQuickChat) void runQuickChat(started);
else if (isNative) void runMainWindow();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
flushSync(() => createRoot(root).render(<StrictMode>{isQuickChat ? <App Content={QuickChat} /> : <App />}</StrictMode>));
