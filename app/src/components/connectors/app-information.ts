import type { Preset } from "../../core/connectors/types";
import type { GoogleServiceId } from "../../core/google/types";

interface AppInformation {
  developer: string;
  category: string;
  website: string;
}

const googleWebsites: Record<GoogleServiceId, AppInformation["website"]> = {
  gmail: "https://mail.google.com/",
  calendar: "https://calendar.google.com/",
  sheets: "https://workspace.google.com/products/sheets/",
  docs: "https://workspace.google.com/products/docs/",
  sites: "https://workspace.google.com/products/sites/",
  drive: "https://workspace.google.com/products/drive/",
  tasks: "https://workspace.google.com/products/tasks/",
  slides: "https://workspace.google.com/products/slides/",
  contacts: "https://contacts.google.com/",
};

export const appInformation: ReadonlyMap<string, AppInformation> = new Map<string, AppInformation>([
  ...Object.entries(googleWebsites).map(([id, website]): [string, AppInformation] => [
    `google:${id}`, { developer: "Google", category: id === "gmail" ? "Communication" : "Productivity", website },
  ]),
  ["preset:google-workspace", { developer: "Google", category: "Productivity", website: "https://workspace.google.com/" }],
  ["obsidian", { developer: "Obsidian", category: "Productivity", website: "https://obsidian.md/" }],
  ["slack", { developer: "Slack", category: "Communication", website: "https://slack.com/" }],
  ["preset:github", { developer: "GitHub", category: "Developer tools", website: "https://github.com/" }],
  ["preset:tailscale", { developer: "Tailscale", category: "Developer tools", website: "https://tailscale.com/" }],
  ["preset:vercel", { developer: "Vercel", category: "Developer tools", website: "https://vercel.com/" }],
]);

export function presetInformation(preset: Preset | undefined): AppInformation | undefined {
  if (!preset) return undefined;
  const known = appInformation.get(`preset:${preset.id}`);
  if (known) return known;
  const { category, setupUrl } = preset;
  if (!category || !URL.canParse(setupUrl) || !setupUrl.startsWith("https://")) return undefined;
  return { developer: preset.label, category, website: setupUrl };
}
