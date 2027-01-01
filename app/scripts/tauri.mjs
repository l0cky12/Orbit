import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
const [command, ...args] = process.argv.slice(2);
// SKYDOCKED_NIGHTLY is the date and the number of a nightly build, such as 20261231.42.
const nightly = process.env.SKYDOCKED_NIGHTLY;
const planned = process.env.SKYDOCKED_VERSION;
if (planned && !/^\d+\.\d+\.\d+(-nightly\.\d{8}\.\d+)?$/.test(planned)) throw new Error("Invalid planned version");
if (nightly) {
  if (!/^\d{8}\.\d+$/.test(nightly)) throw new Error(`SKYDOCKED_NIGHTLY must look like 20261231.42, not ${nightly}`);
  const [, release] = /^version = "(.+)"$/m.exec(readFileSync(new URL("../../src-tauri/Cargo.toml", import.meta.url), "utf8"));
  if (planned && !planned.endsWith(`-nightly.${nightly}`)) throw new Error("Nightly number mismatch");
  args.unshift("--features", "nightly", "--config", "../src-tauri/nightly.json", "--config", JSON.stringify({ version: planned || `${release}-nightly.${nightly}` }));
}
if (planned && !nightly && !planned.includes("-")) args.unshift("--config", JSON.stringify({ version: planned }));
if (process.platform === "win32") {
  if (command === "build" || command === "bundle") {
    args.unshift("--config", "../src-tauri/windows-resources.json");
    const pubkey = process.env.SKYDOCKED_UPDATE_KEY;
    if (pubkey) {
      const index = args.indexOf("--");
      args.splice(index < 0 ? args.length : index, 0, "--config", JSON.stringify({ plugins: { updater: { pubkey } } }));
      process.env.VITE_WINDOWS_CHANNEL = nightly ? "nightly" : "stable";
    }
  }
  if (command === "dev") args.unshift("--no-dev-server");
}
const result = spawnSync(process.execPath, [cli, command, ...args], {
  env: { ...process.env, TAURI_APP_PATH: "../src-tauri" },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
