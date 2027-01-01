import { list, object, record, text } from "../../lib/parse";
import type { NewAgent } from "./types";

interface Npx {
  package: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}

const npm = object<Npx>({ package: text }, { args: list(text), env: record(text) });
const packageOf = object<{ npx: Npx }>({ npx: npm }, {});
const entry = object<{ name: string; distribution: { npx: Npx } }>({ name: text, distribution: packageOf }, {});
const registry = object<{ agents: readonly unknown[] }>({ agents: list((value) => value) }, {});

/** An imported registry can only prefill the form. agentd validates the exact npm version again on submit. */
export function readRegistry(input: unknown): NewAgent[] {
  const { agents } = registry(input);
  if (agents.length > 5000) throw new Error("Choose a registry with at most 5,000 agents.");
  return agents.flatMap((value) => {
    try {
      const { name, distribution: { npx } } = entry(value);
      const { package: command, args = [], env = {} } = npx;
      if (!name.trim() || name.length > 60 || command.length > 500 || args.length > 50 || Object.keys(env).length) return [];
      if (!/^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+@\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/.test(command)) return [];
      if (args.some((arg) => arg.length > 1000 || /[\r\n]/.test(arg))) return [];
      return [{ name, command, args }];
    } catch {
      // Non-npm distributions and malformed records are not installable.
      return [];
    }
  });
}
