import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const licences = ["fonts/Inter-OFL.txt", "fonts/BricolageGrotesque-OFL.txt", "providers/LICENSE", "marketplace/docker-LICENSE.txt"].map((file) =>
  readFileSync(new URL(`src/assets/${file}`, import.meta.url), "utf8").trim());

for (const library of ["age-encryption", "@scure/base", "@noble/ciphers", "@noble/hashes", "@noble/curves", "@noble/post-quantum"]) {
  licences.push(readFileSync(new URL(`node_modules/${library}/LICENSE`, import.meta.url), "utf8").trim());
}
licences.push(readFileSync(new URL("node_modules/pdfjs-dist/LICENSE", import.meta.url), "utf8").trim());

const keepLicences: Plugin = {
  name: "skydocked-licences",
  transformIndexHtml: (html) => html.replace("<!doctype html>\n", (line) => `${line}${licences.map((licence) => `<!--\n${licence}\n-->\n`).join("")}`),
};

/** One big file opens from disk. The desktop app has separate ones, because it reads and runs them sooner. */
const inFiles = process.env.SKYDOCKED_PAGE_FILES === "1";

/** Otherwise the text would first show in another font. */
const loadFontEarly: Plugin = {
  name: "skydocked-early-font",
  transformIndexHtml: {
    order: "post",
    handler: (_html, { bundle }) => Object.keys(bundle ?? {}).filter((file) => file.includes("InterVariable")).map((file) => ({
      tag: "link", attrs: { rel: "preload", as: "font", type: "font/ttf", crossorigin: true, href: `/${file}` }, injectTo: "head" as const,
    })),
  },
};

export default defineConfig({
  plugins: [react(), keepLicences, inFiles ? loadFontEarly : viteSingleFile()],
});
