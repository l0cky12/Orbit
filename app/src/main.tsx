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
import "./styles/responsive.css";
import "./styles/app.css";
import { onKeyDown } from "./ui/keyboard";
import { params } from "./ui/params";
import { start } from "./ui/session";

const page = document.documentElement;
page.toggleAttribute("data-frozen", params.frozen);
if (params.layout) page.dataset.layout = params.layout;

document.addEventListener("keydown", onKeyDown);
if (!params.frozen) document.addEventListener("pointermove", followPointer);
attachInspector();
void start();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
/* Drawn before the browser paints, so the window never shows an empty frame. */
flushSync(() => createRoot(root).render(<StrictMode><App /></StrictMode>));
