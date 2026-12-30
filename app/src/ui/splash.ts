import { params } from "./params";

const splash = document.getElementById("splash");

// Quick Chat, Point and chat and the capture mode use the same page. This file runs first, before Skydocked reads its settings.
if (params.quick !== null || params.point !== null || params.frozen) splash?.remove();

/** Opens the moon onto Skydocked. It can open at any moment of the animation, so Skydocked never waits for it. */
export function openSky() {
  if (!splash?.isConnected) return;
  if (document.hidden) return splash.remove();
  splash.addEventListener("animationend", ({ animationName }) => {
    if (animationName === "splash-open") splash.remove();
  });
  // Waiting for the first frame of Skydocked made each launch about 250 ms longer, and the moon did not open more smoothly.
  splash.classList.add("is-open");
}
