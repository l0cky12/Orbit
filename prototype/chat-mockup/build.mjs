// Puts the font, icons, bot shapes, styles and scripts in one HTML file.
import { readFileSync as r, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
const at = (f) => new URL(f, import.meta.url);
const s = (f) => r(at(f), "utf8");
const { outputFiles: [{ text: js }] } = await build({ entryPoints: [fileURLToPath(at("app.js"))], bundle: true, charset: "utf8", format: "iife", write: false });
const head = `<title>Skydocked chat</title>
<meta name="claude:search" content="Clickable mock-up of the Skydocked chat: a bot sidebar, a conversation with replies, tables, code, files and pictures, and a message box you can type in. All people, bots and messages are examples.">
<style>@font-face{font-family:"Skydocked Sans";src:url(data:font/woff2;base64,${r(at("inter.woff2")).toString("base64")}) format("woff2");font-weight:100 900}
${s("style.css")}</style>`;
const body = `${s("body.html")}
<script>${js}</script>`;
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${head}</head><body>
${body}</body></html>`;
writeFileSync(at("skydocked-chat.html"), html);
// The Artifact host adds its own document frame.
writeFileSync(at("skydocked-chat.artifact.html"), `${head}\n${body}`);
console.log((html.length / 1024).toFixed(0) + " KB");
