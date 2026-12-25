import type { IconName } from "../lib/icon-paths";
import { number, object, oneOf, text } from "../lib/parse";

export interface PageRef {
  readonly id: string;
  readonly title: string;
  readonly version: number;
}

/** What a call does to a Page, and the Page it left once the call has ended well. */
export interface PageCall {
  readonly change: "created" | "updated";
  readonly page?: PageRef;
}

export const pageCall = object<PageCall>({ change: oneOf(["created", "updated"]) }, { page: object<PageRef>({ id: text, title: text, version: number }, {}) });

export interface PageRevision extends PageRef {
  readonly updatedAt: string;
}

export interface PageShare {
  readonly path: string;
  readonly url: string;
  /** Null while the relay for the iPhone app is not running. */
  readonly tailscaleUrl: string | null;
}

export interface PageView extends PageRevision {
  readonly latest: number;
  /** A document without scripts, which agentd made. */
  readonly html: string;
  /** Newest first. */
  readonly revisions: readonly PageRevision[];
  readonly share: PageShare | null;
}

export type PageFormat = "markdown" | "html";
export interface PageFile {
  readonly name: string;
  readonly type: string;
  readonly text: string;
}

/** Null for the tools that have nothing to do with Pages. */
export function describePageTool(tool: string, title: string): { title: string; app: IconName; pageCall?: PageCall } | null {
  switch (tool) {
    case "write_page":
      return { title: `Create the Page ${title}`, app: "page", pageCall: { change: "created" } };
    case "edit_page":
      return { title: title ? `Update the Page ${title}` : "Update a Page", app: "edit", pageCall: { change: "updated" } };
    case "read_page":
      return { title: "Read a Page", app: "page" };
    case "list_pages":
      return { title: "List the Pages", app: "page" };
    default:
      return null;
  }
}

function pageIn(output: string): PageRef | null {
  try {
    const { id, title, version } = JSON.parse(output) as Record<string, unknown>;
    return typeof id === "string" && typeof title === "string" && typeof version === "number" ? { id, title, version } : null;
  } catch {
    return null;
  }
}

/** Only the call that `describePageTool` marked can leave a Page, so another tool cannot print its way to a card. */
export function endedPageCall(call: PageCall | undefined, isOk: boolean, output: string): { pageCall?: PageCall } {
  const page = call && isOk ? pageIn(output) : null;
  return call && page ? { pageCall: { ...call, page } } : {};
}
