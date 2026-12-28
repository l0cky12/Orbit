import type { GoogleServiceId } from "../../core/google/types";

interface AppInformation {
  developer: string;
  category: "Communication" | "Productivity" | "Developer tools";
  website: `https://${string}`;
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

// When #304 exposes preset metadata, use it for the preset entries here.
// Keep the built-in Google services, Obsidian, and Slack keyed by their app IDs.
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
