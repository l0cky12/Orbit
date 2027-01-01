const MAX_HEIGHT = 176;
const ONE_LINE = 30;

let lastBodyDockHeight = "";
let lastChatEl: HTMLElement | null = null;
let lastDockGrow = "";

export function fitComposer() {
  const input = document.getElementById("composer-input");
  if (input) {
    input.style.height = "auto";
    const height = input.scrollHeight;
    input.style.height = `${Math.min(height, MAX_HEIGHT)}px`;
    const composer = input.closest(".composer");
    const tall = height > ONE_LINE;
    if (composer && composer.classList.contains("is-tall") !== tall) {
      composer.classList.toggle("is-tall", tall);
    }
  }
  const dock = document.getElementById("dock");
  if (!dock) return;
  const dockHeight = dock.offsetHeight;
  if (dock.closest(".bot-chat")) {
    const nextBodyDock = `${dockHeight}px`;
    if (nextBodyDock !== lastBodyDockHeight) {
      lastBodyDockHeight = nextBodyDock;
      document.body.style.setProperty("--bot-dock-height", nextBodyDock);
    }
  }
  const chat = document.getElementById("chat");
  if (!chat) return;
  const css = getComputedStyle(document.documentElement);
  const rest = parseFloat(css.getPropertyValue("--composer-height")) + parseFloat(css.getPropertyValue("--composer-bottom"));
  const nextGrow = `${dockHeight - rest}px`;
  if (chat !== lastChatEl || nextGrow !== lastDockGrow) {
    lastChatEl = chat;
    lastDockGrow = nextGrow;
    chat.style.setProperty("--dock-grow", nextGrow);
  }
}
