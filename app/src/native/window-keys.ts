import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { toast } from "../ui/overlay-state";
import { isNative, troubleOf } from "./bridge";

let zoom = 10;

async function toggleFullscreen() {
  const main = getCurrentWindow();
  await main.setFullscreen(!(await main.isFullscreen()));
}

export function windowKey(event: KeyboardEvent) {
  if (!isNative || event.altKey || event.metaKey) return false;
  const failed = (error: unknown) => toast(troubleOf(error));
  if (event.key === "F11" && !event.ctrlKey && !event.shiftKey) {
    if (!event.repeat) void toggleFullscreen().catch(failed);
    return true;
  }
  if (!event.ctrlKey || !["+", "=", "-", "0"].includes(event.key)) return false;
  zoom = event.key === "0" ? 10 : Math.max(5, Math.min(20, zoom + (event.key === "-" ? -1 : 1)));
  void getCurrentWebview().setZoom(zoom / 10).catch(failed);
  return true;
}
