import { load } from "./vite.mjs";

export const page = { focused: false };
export const answers = {
  home_status: () => ({ kind: "local" }),
  load_documents: () => ({}),
  desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" } }),
};
export const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

const callbacks = [];
export function channel({ id }) {
  let index = 0;
  return (message) => callbacks[id]({ index: index++, message });
}
const events = new Map();
answers["plugin:event|listen"] = ({ event, handler }) => void events.set(event, callbacks[handler]);
export async function emit(event, payload) {
  events.get(event)({ event, payload });
  await settled();
}

const windowEvents = new EventTarget();
export async function focus(focused) {
  page.focused = focused;
  windowEvents.dispatchEvent(new Event(focused ? "focus" : "blur"));
  await settled();
}

const stored = new Map();
function store(key, newValue) {
  if ((stored.get(key) ?? null) === newValue) return;
  stored.set(key, newValue);
  windowEvents.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
}

export function openWindow(search) {
  Object.assign(globalThis, {
    isTauri: true,
    localStorage: { setItem: store, removeItem: (key) => store(key, null) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: (run) => setTimeout(run),
    HTMLTextAreaElement: class {},
    location: new URL(`http://skydocked.test/${search}`),
    document: { hasFocus: () => page.focused, getElementById: () => null },
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    __TAURI_INTERNALS__: {
      transformCallback: (run) => callbacks.push(run) - 1,
      unregisterCallback() {},
      invoke: async (command, args, options) => answers[command]?.(args, options) ?? null,
    },
  });
  globalThis.window = globalThis;
}

/** A fresh install has one Bot, so a test that needs more starts from a saved profile with the sample Bots. */
export async function openUsedWindow(search) {
  openWindow(search);
  const { sampleWithRuns } = await load("/src/core/sample.ts");
  const { firstView } = await load("/src/ui/state.ts");
  const saved = JSON.stringify({ version: 1, value: { world: sampleWithRuns(), view: firstView } });
  answers.load_documents = () => ({ skydocked: saved });
}
