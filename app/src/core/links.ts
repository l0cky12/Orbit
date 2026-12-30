import { splitEvent } from "./triggers/fence";
import type { Item } from "./types";

export interface LinkPreview {
  readonly url: string;
  readonly domain: string;
  readonly title: string;
  readonly description: string;
}

export interface PreviewAnswer {
  readonly url: string;
  readonly preview: LinkPreview | null;
  readonly reason?: string;
}

const MAX_CARDS = 3;

export const BARE_URL = /https?:\/\/[^\s<>"'`()[\]{}\uE000]+/g;
export const LINKED_URL = /\[([^[\]]+)\]\((https?:[^)\s]{1,4000})\)/g;

export const trimUrl = (url: string): string => url.replace(/[.,;:!?*~_]+$/, "");

export function domainOf(url: string): string | null {
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:") ? parsed.hostname.replace(/^www\./, "") : null;
}

export function isYouTube(url: string): boolean {
  const host = domainOf(url);
  return host === "youtu.be" || host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com";
}

function urlKey(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || domainOf(url) === null) return null;
  parsed.hash = "";
  return parsed.href;
}

export function citedUrls(md: string): string[] {
  const prose = md.replace(/^```[\s\S]*?(^```|(?![\s\S]))/gm, "").replace(/`[^`\n]+`/g, "");
  const found = new Map<string, string>();
  const add = (url: string) => {
    const key = urlKey(url);
    if (key !== null && !found.has(key)) found.set(key, url);
  };
  const unlinked = prose.replace(LINKED_URL, (_, _label: string, url: string) => {
    add(url);
    return " ";
  });
  for (const [url] of unlinked.matchAll(BARE_URL)) add(trimUrl(url));
  return [...found.values()];
}

// Both link patterns require this literal prefix.
export const mayContainUrl = (text: string) => text.includes("http");

function urlsIn(text: string): string[] {
  if (!mayContainUrl(text)) return [];
  return [...text.matchAll(BARE_URL)].flatMap(([url]) => urlKey(trimUrl(url)) ?? []);
}

const NO_URLS: ReadonlySet<string> = new Set();

export function vouchedUrls(items: readonly Item[]): ReadonlySet<string> {
  const urls = new Set<string>();
  for (const item of items) {
    if (item.kind === "text" && item.from === "user") {
      for (const url of urlsIn(splitEvent(item.md).text)) urls.add(url);
    } else if (item.kind === "tool") {
      const asked = new Set(urlsIn(item.title));
      for (const { label, detail, done } of item.steps) {
        if (!done) continue;
        for (const url of urlsIn(`${label}\n${detail ?? ""}`)) {
          if (!asked.has(url)) urls.add(url);
        }
      }
    }
  }
  return urls.size ? urls : NO_URLS;
}

export const previewable = (md: string, vouched: ReadonlySet<string>): string[] =>
  citedUrls(md)
    .filter((url) => !isYouTube(url) && vouched.has(urlKey(url) ?? ""))
    .slice(0, MAX_CARDS);
