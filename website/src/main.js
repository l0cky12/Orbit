import { enableCopyButtons } from "./copy.js";
import { enableExamples } from "./examples.js";
import { enableWorkflows } from "./workflows.js";

function followPointer() {
  const sky = document.querySelector(".sky");
  const faces = [...sky.querySelectorAll(".face")];
  const motion = matchMedia("(pointer: fine) and (prefers-reduced-motion: no-preference)");
  let frame;

  function look(event) {
    if (frame || !motion.matches || window.scrollY > sky.offsetHeight) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const boxes = faces.map(face => face.getBoundingClientRect());
      faces.forEach((face, index) => {
        const box = boxes[index];
        const x = event.clientX - box.left - box.width / 2;
        const y = event.clientY - box.top - box.height / 2;
        const scale = 7 / Math.max(220, Math.hypot(x, y));
        face.querySelector(".eyes").style.transform = `translate(${x * scale}px, ${y * scale}px)`;
      });
    });
  }

  function reset() {
    cancelAnimationFrame(frame);
    frame = null;
    for (const face of faces) face.querySelector(".eyes").style.transform = "";
  }

  document.addEventListener("pointermove", look, { passive: true });
  document.documentElement.addEventListener("pointerleave", reset);
  motion.addEventListener("change", reset);
}

enableCopyButtons();
enableExamples();
enableWorkflows();
followPointer();

if (import.meta.env.DEV && new URLSearchParams(location.search).get("data") === "worst") {
  document.querySelector("#package-version").textContent = "2026.12.27.0-rc.15+git.91456.9d80878f0b5b1bb6c0bf16f59a1a39e78e4c2935";
}
