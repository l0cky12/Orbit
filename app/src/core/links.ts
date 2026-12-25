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

export const MAX_CARDS = 3;

export const BARE_URL = /https?:\/\/[^\s<>"'`()[\]{}\uE000]+/g;
export const LINKED_URL = /\[([^[\]]+)\]\((https?:[^)\s]{1,4000})\)/g;

/** Punctuation that ends a sentence is not part of the address before it. */
export const trimUrl = (url: string): string => url.replace(/[.,;:!?*~_]+$/, "");

export function domainOf(url: string): string | null {
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:") ? parsed.hostname.replace(/^www\./, "") : null;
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

export function vouchedUrls(items: readonly Item[]): ReadonlySet<string> {
  const texts = items.flatMap((item) => {
    if (item.kind === "text") return item.from === "user" ? [item.md] : [];
    if (item.kind === "tool") return item.steps.flatMap(({ label, detail }) => [label, detail ?? ""]);
    return [];
  });
  return new Set(texts.flatMap((text) => [...text.matchAll(BARE_URL)].flatMap(([url]) => urlKey(trimUrl(url)) ?? [])));
}

export const previewable = (md: string, vouched: ReadonlySet<string>): string[] =>
  citedUrls(md)
    .filter((url) => vouched.has(urlKey(url) ?? ""))
    .slice(0, MAX_CARDS);
