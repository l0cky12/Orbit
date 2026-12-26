import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactPanel } from "../src/components/chat/ArtifactPanel.tsx";
import { sanitizeSvg } from "../src/components/chat/sanitize-svg.ts";
import { Content } from "../src/components/chat/Messages.tsx";

const { svgs, md } = await (await fetch("/cases")).json();
const report = { sanitized: svgs.map(sanitizeSvg), copied: [], saved: [], messages: [] };
addEventListener("message", ({ data }) => report.messages.push(data));
navigator.clipboard.writeText = async (text) => void report.copied.push(text);
HTMLAnchorElement.prototype.click = function () {
  report.saved.push(this.download);
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const root = createRoot(document.getElementById("root"));
async function show(botId) {
  root.render(createElement(Fragment, null,
    createElement(Content, { item: { id: "reply", kind: "text", from: "bot", md }, botId }),
    createElement(ArtifactPanel, { botId })));
  await settle();
}
async function click(target) {
  (typeof target === "string" ? document.querySelector(target) : target).click();
  await settle();
}
const preview = (n) => click(document.querySelectorAll('[data-action="preview-code"]')[n]);
function panel() {
  const frame = document.querySelector("#artifact iframe");
  return {
    open: Boolean(document.querySelector("#artifact")),
    frame: frame && { sandbox: frame.getAttribute("sandbox"), srcdoc: frame.srcdoc },
    empty: document.querySelector(".artifact-empty")?.textContent ?? null,
    source: document.querySelector(".artifact-source")?.textContent ?? null,
  };
}

// Count serializations of the sanitized drawing without replacing the sanitizer.
const outerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "outerHTML");
let drawings = 0;
Object.defineProperty(SVGSVGElement.prototype, "outerHTML", {
  configurable: true,
  get() {
    if (this.querySelector("#dot")) drawings++;
    return outerHTML.get.call(this);
  },
});
const backToPreview = () => click("#artifact button.pill");
await show("pip");
await preview(0);
report.svg = panel();
await click('[data-action="artifact-source"]');
report.svgSource = panel();
await backToPreview();
report.svgAgain = panel();
report.drawingsAfterToggle = drawings;
await click('[data-action="close-artifact"]');
await preview(0);
report.drawingsAfterReopen = drawings;
delete SVGSVGElement.prototype.outerHTML;
await preview(2);
report.notDrawing = panel();
await click('[data-action="artifact-source"]');
await backToPreview();
report.rejectedAgain = panel();
await preview(3);
report.sameCodeAsHtml = panel();
await preview(1);
report.html = panel();
await click('[data-action="artifact-source"]');
report.source = panel();
await click('[data-action="copy-artifact"]');
await click('[data-action="download-artifact"]');
await backToPreview();
report.htmlAgain = panel();
await click('[data-action="close-artifact"]');
report.closed = panel();
await preview(0);
await show("fern");
report.otherBot = panel();
await preview(1);

const hold = document.getElementById("hold");
hold.onload = hold.onerror = () => {
  document.getElementById("report").textContent = JSON.stringify(report);
};
await fetch("/done");
