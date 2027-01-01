// Writes src/acp/agents.json from the public ACP registry. Run it, then `node scripts/acp-agents/check.mjs`, before a commit.
import { writeFileSync } from 'node:fs';
import { CHOSEN } from './chosen.mjs';

const SOURCE = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const PLATFORMS = { 'linux-x86_64': 'x64', 'linux-aarch64': 'arm64' };

const { agents } = await (await fetch(SOURCE, { signal: AbortSignal.timeout(20_000) })).json();

export function entryOf({ id, name, version, description, website, repository, distribution }, choice) {
  const { npx, binary = {} } = distribution;
  const packages = npx && [npx.package, ...(choice.extraPackages ?? [])];
  const builds = Object.entries(PLATFORMS).flatMap(([platform, arch]) => {
    const build = binary[platform];
    return build?.sha256 ? [[arch, { url: build.archive, sha256: build.sha256, cmd: build.cmd, args: build.args ?? [] }]] : [];
  });
  if (!npx && builds.length === 0) throw new Error(`${id} has no npm package and no download with a checksum`);
  const { extraPackages: _, ...ways } = choice;
  return {
    id, name: ways.name ?? name, version, description: ways.description ?? description, website: website ?? repository,
    ...(npx ? { npm: { packages, args: npx.args ?? [], env: npx.env ?? {} } } : { builds: Object.fromEntries(builds) }),
    ...ways,
  };
}

const entries = Object.entries(CHOSEN).map(([id, choice]) => {
  const agent = agents.find((each) => each.id === id);
  if (!agent) throw new Error(`the registry no longer has ${id}`);
  return entryOf(agent, choice);
});
writeFileSync(new URL('../../src/acp/agents.json', import.meta.url), `${JSON.stringify(entries, null, 2)}\n`);
console.log(`wrote ${entries.length} agents`);
