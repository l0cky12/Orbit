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

export function citedUrls(md: string): string[] {
  const prose = md.replace(/^```[\s\S]*?(^```|(?![\s\S]))/gm, "").replace(/`[^`\n]+`/g, "");
  const found = new Map<string, string>();
  const add = (url: string) => {
    const parsed = URL.parse(url);
    if (!parsed || domainOf(url) === null) return;
    parsed.hash = "";
    if (!found.has(parsed.href)) found.set(parsed.href, url);
  };
  const unlinked = prose.replace(LINKED_URL, (_, _label: string, url: string) => {
    add(url);
    return " ";
  });
  for (const [url] of unlinked.matchAll(BARE_URL)) add(trimUrl(url));
  return [...found.values()];
}
