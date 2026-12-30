import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const licences = ["fonts/Inter-OFL.txt", "fonts/BricolageGrotesque-OFL.txt", "providers/LICENSE", "marketplace/docker-LICENSE.txt"].map((file) =>
  readFileSync(new URL(`src/assets/${file}`, import.meta.url), "utf8").trim());

const keepLicences: Plugin = {
  name: "orbit-licences",
  transformIndexHtml: (html) => html.replace("<!doctype html>\n", (line) => `${line}${licences.map((licence) => `<!--\n${licence}\n-->\n`).join("")}`),
};

export default defineConfig({
  plugins: [react(), keepLicences, viteSingleFile()],
});
