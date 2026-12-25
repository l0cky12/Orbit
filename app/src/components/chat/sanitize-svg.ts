import DOMPurify, { type DOMPurify as Purifier } from "dompurify";

const LOCAL = /^\s*#/;
const OUTSIDE = /url\((?![\s'"]*#)|@import/i;

let purifier: Purifier | undefined;

/** Made on first use, because DOMPurify needs a window and some tests load this module in Node. */
function purify() {
  if (purifier) return purifier;
  purifier = DOMPurify();
  purifier.addHook("uponSanitizeAttribute", (_, data) => {
    const linked = data.attrName === "href" || data.attrName.endsWith(":href");
    if ((linked && !LOCAL.test(data.attrValue)) || OUTSIDE.test(data.attrValue)) data.keepAttr = false;
  });
  purifier.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "style" && OUTSIDE.test(node.textContent ?? "")) node.textContent = "";
  });
  return purifier;
}

/** Keeps the first `<svg>` with no scripts, event handlers, `foreignObject` or links outside the drawing. */
export function sanitizeSvg(code: string): string | null {
  const clean = purify().sanitize(code, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["use"],
    FORBID_TAGS: ["foreignObject"],
    RETURN_DOM_FRAGMENT: true,
  });
  const svg = clean?.firstElementChild;
  return svg?.localName === "svg" ? svg.outerHTML : null;
}
