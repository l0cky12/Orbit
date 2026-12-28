import { useEffect, useEffectEvent } from "react";
import { flushSync } from "react-dom";
import { menuOpen, topDialog } from "../../ui/overlay-state";

/** Read the selection before focusing the textarea, which clears it in Chromium. */
export function useSelection(draft: string, write: (text: string) => void) {
  const add = useEffectEvent((event: KeyboardEvent) => {
    if (!event.ctrlKey || event.key.toLowerCase() !== "l" || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.defaultPrevented || event.isComposing || topDialog() || menuOpen()) return;
    const input = document.getElementById("composer-input");
    if (!(input instanceof HTMLTextAreaElement) || input.readOnly) return;
    event.preventDefault();
    if (event.repeat) return;
    const selection = window.getSelection();
    const log = document.getElementById("messages");
    if (selection && !selection.isCollapsed && log?.contains(selection.anchorNode) && log.contains(selection.focusNode)) {
      const text = selection.toString();
      if (text.trim()) {
        selection.removeAllRanges();
        flushSync(() => write(draft && !draft.endsWith("\n") ? draft + "\n" + text : draft + text));
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    input.focus();
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => add(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
