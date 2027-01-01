import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
execSync("npm run build", { stdio: "inherit", env: { ...process.env, SKYDOCKED_REQUIRE_GOOGLE_CLIENT: "1" } });
execSync("npm --prefix app run build", { stdio: "inherit", env: { ...process.env, SKYDOCKED_PAGE_FILES: "1" } });
execSync("npm run build:tailnet:windows", { stdio: "inherit" });

mkdirSync("artifacts/bundle", { recursive: true });
copyFileSync(process.execPath, "artifacts/bundle/node.exe");
execSync("node scripts/bundle-agentd.mjs artifacts/bundle/agentd", { stdio: "inherit" });
