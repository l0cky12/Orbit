import docker from "./sample-docker.json";
import type { Download, Market, MarketService, Pack } from "./packs";

const repository = "l0cky12/Orbal-market";
const packs: Pack[] = [
  {
    id: "humanizer", name: "Humanizer", author: "Siqi Chen", category: "Writing", version: "sample",
    description: "Edit a draft for natural phrasing without changing the facts.",
    skills: [{ id: "humanizer", name: "Humanizer", description: "Keep the writer's voice when editing.", sha256: "sample" }],
  },
  {
    id: "matt-pocock", name: "Matt Pocock Skills", author: "Matt Pocock", category: "Developer tools", version: "sample",
    description: "Design modules and test ideas with practical engineering workflows.",
    skills: [
      { id: "grilling", name: "Grilling", description: "Ask questions about an idea before committing to it.", sha256: "sample" },
      { id: "diagnosing-bugs", name: "Diagnosing bugs", description: "Find the smallest way to reproduce a bug.", sha256: "sample" },
    ],
  },
  {
    id: "pstack", name: "P-Stack", author: "Lauren Tan and Michael Denyer", category: "Developer tools", version: "sample",
    description: "Plan a change, write a regression test and explain the result.",
    skills: [
      { id: "sharpen", name: "Sharpen", description: "Turn a vague request into a clear task.", sha256: "sample" },
      { id: "unslop", name: "Unslop", description: "Cut filler and use clear language.", sha256: "sample" },
      { id: "architect", name: "Architect", description: "Plan the parts of a change before writing code.", sha256: "sample" },
      { id: "verify", name: "Verify", description: "Check the result through the main entry point.", sha256: "sample" },
      { id: "review", name: "Review", description: "Inspect a change for regressions.", sha256: "sample" },
      { id: "document", name: "Document", description: "Write down how the finished change works.", sha256: "sample" },
    ],
  },
];

/** In-memory examples. The browser demo never contacts a catalog or stores anyone's approvals. */
export function createSampleMarket(): MarketService {
  const downloads = new Map<string, Download>();
  let revision = 0;
  const find = (repo: string, id: string) => (repo === docker.repository ? docker.packs : packs).find((pack) => pack.id === id);
  const overview = (): Market => ({
    builtIn: [docker],
    catalogs: [{
      repository, packs,
      templates: [
        { id: "editor", name: "Copy editor", category: "Writing", description: "Tighten drafts without losing your voice.",
          instructions: "Preserve facts and meaning. Flag ambiguous wording before editing.", shape: "clover", color: "green" },
        { id: "reviewer", name: "Code reviewer", category: "Developer tools", description: "Check changes for regressions.",
          instructions: "Read the diff. Point to the file and line for each issue.", shape: "gem", color: "purple" },
      ],
    }],
    downloads: [...downloads.values()],
    problems: [],
  });
  return {
    listSkillPacks: async () => overview(),
    refreshSkillPacks: async () => overview(),
    async previewSkill({ repository, packId, skillId }) {
      const item = find(repository, packId)?.skills.find(({ id }) => id === skillId);
      if (!item) throw new Error("This skill is no longer available.");
      return { source: `---\nname: ${item.name}\ndescription: ${item.description}\n---\n\nSample instructions for ${item.name}.` };
    },
    async changeSkillPack(request) {
      const { repository, packId, previous } = request;
      const old = downloads.get(packId);
      const pack = find(repository, packId);
      if (!pack || (old?.revision ?? null) !== previous) throw new Error("Open this pack again to see the latest version.");
      if (request.kind === "remove") downloads.delete(packId);
      else downloads.set(packId, { repository, pack, revision: String(++revision), skills: request.skills, bots: request.bots });
      return overview();
    },
  };
}
