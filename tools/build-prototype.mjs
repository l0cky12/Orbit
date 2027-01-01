import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "prototype");
const read = (path, encoding = "utf8") => readFileSync(resolve(source, path), encoding);

const inlineFonts = (css, from) =>
  css.replace(/url\("([^"#][^"]*\.ttf)"\)/g, (_, path) =>
    `url("data:font/ttf;base64,${read(resolve(source, dirname(from), path), "base64")}")`);

const page = read("index.html")
  .replace("<!doctype html>\n", (line) => `${line}<!--\n${read("assets/fonts/Inter-OFL.txt").trim()}\n-->\n`)
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, path) => `<style>\n${inlineFonts(read(path), path)}</style>`)
  .replace(/<script src="([^"]+)"><\/script>/g, (_, path) => `<script>\n${read(path)}</script>`);

const leftover = page.match(/<link [^>]*href|<script src|url\("(?!data:)[^"]*"\)|@import/);
if (leftover) throw new Error(`Still points outside the file: ${leftover[0]}`);

mkdirSync(resolve(root, "dist"), { recursive: true });
writeFileSync(resolve(root, "dist/skydocked.html"), page);
console.log(`dist/skydocked.html, ${(Buffer.byteLength(page) / 1024).toFixed(0)} KB`);
