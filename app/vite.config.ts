import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const licence = readFileSync(new URL("src/assets/fonts/Inter-OFL.txt", import.meta.url), "utf8").trim();

const keepFontLicence: Plugin = {
  name: "orbit-font-licence",
  transformIndexHtml: (html) => html.replace("<!doctype html>\n", (line) => `${line}<!--\n${licence}\n-->\n`),
};

export default defineConfig({
  plugins: [react(), keepFontLicence, viteSingleFile()],
});
