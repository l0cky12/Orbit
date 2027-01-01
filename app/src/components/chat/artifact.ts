import { fileTime, safeName, type ExportFile } from "../../core/export";

export type ArtifactKind = "html" | "svg";

export interface Artifact {
  readonly kind: ArtifactKind;
  readonly code: string;
}

const KINDS = new Map<string, ArtifactKind>([["html", "html"], ["htm", "html"], ["svg", "svg"]]);
const TYPES: Readonly<Record<ArtifactKind, string>> = { html: "text/html", svg: "image/svg+xml" };

export const artifactKind = (lang: string): ArtifactKind | null => KINDS.get(lang.trim().toLowerCase()) ?? null;

/** Scripts stay off and the origin stays opaque, so an artifact cannot reach Skydocked, its storage or agentd. */
export const FRAME_SANDBOX = "";
const FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'";

const SVG_PAGE = "<style>html, body { height: 100%; margin: 0; } body { display: grid; place-items: center; } svg { max-width: 100%; max-height: 100%; }</style>";

export const frameDocument = (kind: ArtifactKind, body: string): string =>
  `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">${kind === "svg" ? SVG_PAGE : ""}${body}`;

function titleOf(code: string) {
  const title = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(code)?.[1] ?? "";
  return title.replace(/&#?\w+;/g, " ");
}

export function artifactFile({ kind, code }: Artifact, now = new Date()): ExportFile {
  const title = titleOf(code);
  const name = /[\p{L}\p{N}]/u.test(title) ? safeName(title) : "artifact";
  return { name: `skydocked-${name}-${fileTime(now)}.${kind}`, type: TYPES[kind], text: code };
}
