import { useLayoutEffect, useRef } from "react";

/** Goes on the Close button of a panel that covers the chat. Closing gives the focus back to what opened the panel. */
export function usePanelFocus() {
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element>(null);
  useLayoutEffect(() => {
    const button = close.current;
    // Strict mode runs this twice, and the second time the button has the focus already.
    if (document.activeElement !== button) opener.current = document.activeElement;
    button?.focus();
    return () => {
      requestAnimationFrame(() => {
        if (!button?.isConnected && opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
      });
    };
  }, []);
  return close;
}
