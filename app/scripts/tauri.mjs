import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
const [command, ...args] = process.argv.slice(2);
if (process.platform === "win32") {
  if (command === "build" || command === "bundle") args.unshift("--config", "../src-tauri/windows-resources.json");
  if (command === "dev") args.unshift("--no-dev-server");
}
const result = spawnSync(process.execPath, [cli, command, ...args], {
  env: { ...process.env, TAURI_APP_PATH: "../src-tauri" },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
