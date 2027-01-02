const WINDOW = { width: 1536, height: 912, scale: 1 };

const click = (selector) => (tab) => tab.click(selector);
const openDetails = (page) => click(`#details [data-action="set-tab"][data-tab="${page}"]`);
const expandMoreDetails = async (tab) => {
  await tab.evaluate(`(() => {
    const summary = [...document.querySelectorAll("#details summary")].find((el) => el.textContent.includes("More details"));
    if (!summary) throw new Error("More details is missing");
    if (!summary.parentElement.open) summary.click();
    document.querySelector('[data-action="open-computer"]')?.scrollIntoView({ block: "center" });
  })()`);
};

const screen = (id, title, extra = {}) =>
  ["dark", "light"].map((theme) => ({
    name: `${id}-${theme}`,
    title: `${title}, ${theme}`,
    theme,
    ...WINDOW,
    query: extra.query ?? "demo",
    bot: extra.bot,
    loaded: extra.loaded ?? `document.querySelector("#composer-input")`,
    ready: extra.ready ?? extra.loaded ?? `document.querySelector("#composer-input")`,
    open: extra.open,
  }));

export const scenes = [
  ...screen("chat", "Main chat with the sidebar and details"),
  ...screen("approval", "Approval card", { bot: "sprocket", ready: `document.querySelector('[aria-label="Approval request"], .card')` }),
  ...screen("question", "Open question card", { bot: "tally", ready: `document.querySelector('.question[data-state="open"], .question')` }),
  ...screen("library", "Library tab", { bot: "quill", open: openDetails("library"), ready: `document.querySelector("#library-search")` }),
  ...screen("pages", "Library Pages filter", {
    bot: "pip",
    ready: `document.querySelector("#library-search")`,
    async open(tab) {
      await openDetails("library")(tab);
      await tab.click('[data-filter="pages"]');
    },
  }),
  ...screen("computer", "Bot computer in the details pane", {
    ready: `document.querySelector('[data-action="open-computer"]')`,
    open: expandMoreDetails,
  }),
  ...screen("browser", "Browser tab", { open: openDetails("browser"), ready: `document.querySelector("#tab-panel[data-tab='browser']")` }),
  ...screen("settings", "Settings", {
    ready: `document.querySelector('dialog[open] .settings-nav')`,
    open: (tab) => tab.evaluate(`Skydocked.openSettings("general")`),
  }),
  ...screen("onboarding", "Onboarding", {
    query: "onboarding",
    loaded: `document.querySelector('dialog[open]')`,
    ready: `document.querySelector('dialog[open]')`,
  }),
  ...screen("voice", "Voice chat", {
    ready: `document.querySelector('[aria-label^="Call with"], .call-island, [data-action="voice-chat"]')`,
    async open(tab) {
      await tab.click('[data-action="voice-chat"]');
    },
  }),
  ...screen("apps", "Apps and Bot templates", {
    ready: `document.querySelector('dialog[open]')`,
    open: (tab) => tab.key("m", { ctrl: true, shift: true }),
  }),
  ...screen("palette", "Command palette", {
    ready: `document.querySelector('dialog[open], .palette')`,
    open: (tab) => tab.evaluate(`Skydocked.actions["open-palette"]()`),
  }),
  ...screen("create-bot", "Create Bot dialog", {
    ready: `document.querySelector('dialog[open]')`,
    open: (tab) => tab.evaluate(`Skydocked.actions["create-bot"]()`),
  }),
  ...screen("composer-menu", "Composer menu", {
    ready: `document.querySelector(".menu, .composer-menu")`,
    open: click('[data-action="composer-menu"]'),
  }),
];

export const sceneFile = (scene) => `${scene.name}.png`;
