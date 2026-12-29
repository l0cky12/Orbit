import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundleAgentd } from "../../scripts/bundle-agentd.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
execSync("npm run build", { stdio: "inherit" });
execSync("npm --prefix app run build", { stdio: "inherit", env: { ...process.env, ORBIT_PAGE_FILES: "1" } });
execSync("npm run build:tailnet:windows", { stdio: "inherit" });

mkdirSync("artifacts/bundle", { recursive: true });
copyFileSync(process.execPath, "artifacts/bundle/node.exe");
await bundleAgentd("artifacts/bundle/agentd");
