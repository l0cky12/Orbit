import { execSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
execSync("npm run build", { stdio: "inherit" });
execSync("npm --prefix app run build", { stdio: "inherit" });
execSync("npm run build:tailnet:windows", { stdio: "inherit" });

const daemon = "artifacts/bundle/agentd";
mkdirSync(daemon, { recursive: true });
copyFileSync(process.execPath, "artifacts/bundle/node.exe");
for (const file of ["package.json", "package-lock.json"]) copyFileSync(file, `${daemon}/${file}`);
execSync("npm ci --omit=dev --no-fund --no-audit", { cwd: daemon, stdio: "inherit" });
rmSync(`${daemon}/dist`, { recursive: true, force: true });
cpSync("dist", `${daemon}/dist`, { recursive: true, filter: (path) => !path.endsWith(".exe~") });
