export const page = { focused: false };
export const answers = {
  load_documents: () => ({}),
  desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" } }),
};
export const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

const callbacks = [];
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
    location: new URL(`http://orbit.test/${search}`),
    document: { hasFocus: () => page.focused, getElementById: () => null },
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    __TAURI_INTERNALS__: {
      transformCallback: (run) => callbacks.push(run) - 1,
      unregisterCallback() {},
      invoke: async (command, args) => answers[command]?.(args) ?? null,
    },
  });
  globalThis.window = globalThis;
}
