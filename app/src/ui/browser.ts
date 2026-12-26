import { createBrowser } from "../core/browser/store";
import { useStore } from "../lib/store";
import { shell, troubleOf } from "../native/bridge";

export const browser = createBrowser(shell, troubleOf);

export const useBrowser = () => useStore(browser, (state) => state);
