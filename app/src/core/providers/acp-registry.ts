import { list, object, record, text } from "../../lib/parse";
import type { AgentSettings } from "./types";

interface Npx {
  package: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}
const npx = object<Npx>({ package: text }, { args: list(text), env: record(text) });
const distribution = object<{ npx: Npx }>({ npx }, {});
const unpack = object<{ name: string; distribution: { npx: Npx } }>({ name: text, distribution }, {});
const packageName = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;

/** Import suggestions only. The daemon independently validates the edited package and arguments before saving. */
export function registryEntries(data: unknown): AgentSettings[] {
  if (!data || typeof data !== "object" || !("agents" in data) || !Array.isArray(data.agents)) throw new Error("Choose an ACP registry JSON file with an agents list.");
  if (data.agents.length > 5000) throw new Error("Choose a registry with at most 5,000 entries.");
  const entries: AgentSettings[] = [];
  for (const item of data.agents) {
    try {
      const { name, distribution: { npx: { package: command, args = [], env = {} } } } = unpack(item);
      if (!name.trim() || name.length > 60 || command.length > 500 || !packageName.test(command) || Object.keys(env).length) continue;
      if (args.length > 50 || args.some((arg) => arg.length > 1000 || /[\p{Cc}\p{Cf}]/u.test(arg)) || /[\p{Cc}\p{Cf}]/u.test(name)) continue;
      entries.push({ name, command, args });
    } catch {
      // Other distributions can appear alongside npx in the same registry.
    }
  }
  if (!entries.length) throw new Error("No compatible agents. Choose a registry with pinned npm versions and no preset environment variables.");
  return entries;
}
