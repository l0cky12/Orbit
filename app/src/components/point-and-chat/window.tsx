import { useLayoutEffect } from "react";
import { isNative, troubleOf } from "../../native/bridge";
import { useTheme } from "../../ui/session";
import { desktopScreen } from "./desktop";
import { createOverlay } from "./overlay";
import { PointAndChat } from "./PointAndChat";
import { sampleScreen } from "./sample";

const overlay = createOverlay(isNative ? desktopScreen : sampleScreen, troubleOf);

/** Runs once, because the desktop hands over each capture only once. */
export const openPointAndChat = () => overlay.open();

export function PointAndChatWindow() {
  const theme = useTheme();
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return <PointAndChat overlay={overlay} />;
}
