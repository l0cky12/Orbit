import { sizeText } from "../library/rows";

const KINDS = {
  "image/png": { noun: "Images", limit: 3_750_000, ending: /\.png$/i, extension: ".png" },
  "image/jpeg": { noun: "Images", limit: 3_750_000, ending: /\.jpe?g$/i, extension: ".jpg" },
  "image/gif": { noun: "Images", limit: 3_750_000, ending: /\.gif$/i, extension: ".gif" },
  "image/webp": { noun: "Images", limit: 3_750_000, ending: /\.webp$/i, extension: ".webp" },
  "application/pdf": { noun: "PDFs", limit: 10_000_000, ending: /\.pdf$/i, extension: ".pdf" },
  "text/plain": { noun: "Text files", limit: 1_000_000, ending: /$/, extension: "" },
} as const;

export type AttachmentType = keyof typeof KINDS;

export const MAX_FILES = 10;

/** A file that passed the checks and is not sent yet. `data` is Base64. */
export interface CheckedFile {
  readonly name: string;
  readonly type: AttachmentType;
  readonly size: number;
  readonly data: string;
}

/** A file from the page or from the shell, not checked yet. */
export interface ChosenFile {
  readonly name: string;
  readonly size: number;
  slice(start: number, end?: number): Blob;
}

export interface SentFile {
  readonly path: string;
  readonly name: string;
  readonly type: AttachmentType;
  readonly size: string;
}

export type Checked = { readonly ok: true; readonly file: CheckedFile } | { readonly ok: false; readonly problem: string };

const HEAD_BYTES = 4096;

export const isImage = (type: AttachmentType) => type.startsWith("image/");
export const dataUrl = (type: AttachmentType, data: string) => `data:${type};base64,${data}`;

function isText(bytes: Uint8Array, cutShort: boolean) {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cutShort });
    return true;
  } catch {
    return false;
  }
}

/** The first bytes decide, because a name or a type from the system can be wrong. */
function typeOf(head: Uint8Array, cutShort: boolean): AttachmentType | null {
  const start = String.fromCharCode(...head.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF[^]{4}WEBP/.test(start)) return "image/webp";
  if (start.startsWith("%PDF-")) return "application/pdf";
  return isText(head, cutShort) ? "text/plain" : null;
}

export function toBase64(bytes: Uint8Array & { toBase64?(): string }) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();

  let binary = "";
  for (let at = 0; at < bytes.length; at += 32_768) binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(binary);
}

const refused = (problem: string): Checked => ({ ok: false, problem });

export async function checkFile(file: ChosenFile): Promise<Checked> {
  const unsupported = () => refused(`${file.name} can't be attached. Use an image (PNG, JPEG, GIF or WebP), a PDF or a text file.`);
  try {
    if (file.size === 0) return refused(`${file.name} is empty.`);
    const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
    const type = typeOf(head, file.size > HEAD_BYTES);
    if (!type) return unsupported();
    const { noun, limit, ending, extension } = KINDS[type];
    if (file.size > limit) return refused(`${file.name} is too large (${sizeText(file.size)}). ${noun} can be up to ${limit / 1e6} MB.`);
    const bytes = new Uint8Array(await file.slice(0).arrayBuffer());
    if (type === "text/plain" && !isText(bytes, false)) return unsupported();
    const name = file.name.replace(/[\p{C}\p{Zl}\p{Zp}/\\]/gu, "_");
    return { ok: true, file: { name: ending.test(name) ? name : name + extension, type, size: bytes.length, data: toBase64(bytes) } };
  } catch {
    return refused(`${file.name} could not be read.`);
  }
}

const LINE = /^Attached file: (attachments\/[0-9a-f]{8}\/([^/]+)) \((\S+), ([^()]+)\)$/;

function fileIn(line: string): SentFile | null {
  const [, path, name, type, size] = LINE.exec(line) ?? [];
  return path && name && type && size && Object.hasOwn(KINDS, type) ? { path, name, type: type as AttachmentType, size } : null;
}

/**
 * The message itself names its files. The Bot reads the path, and agentd looks for these lines at the end to show the model the images (src/attachments.ts).
 * A message that agentd refused returns to the draft with its lines, above newer text, so those lines move to the end.
 * They start the draft or follow a blank line, outside a code block. Any other such line is text that somebody wrote or pasted.
 */
export function messageWith(draft: string, files: readonly { readonly path: string; readonly file: CheckedFile }[]) {
  const text: string[] = [];
  const named: string[] = [];
  let isCode = false;
  for (const line of draft.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) isCode = !isCode;
    (!isCode && fileIn(line) && !text.at(-1)?.trim() ? named : text).push(line);
  }
  named.push(...files.map(({ path, file }) => `Attached file: ${path} (${file.type}, ${sizeText(file.size)})`));
  if (!named.length) return draft;
  return [text.join("\n").trim(), named.join("\n")].filter(Boolean).join("\n\n");
}

export function splitMessage(md: string): { readonly text: string; readonly files: readonly SentFile[] } {
  const lines = md.split("\n");
  const files: SentFile[] = [];
  for (let line = lines.at(-1); line !== undefined; line = lines.at(-1)) {
    const file = fileIn(line);
    if (file) files.unshift(file);
    else if (line.trim()) break;
    lines.pop();
  }
  return { text: files.length ? lines.join("\n") : md, files };
}

export function labelOf({ name, type, size }: Pick<SentFile, "name" | "type" | "size">) {
  const extension = /\.(\w{1,8})$/.exec(name)?.[1];
  return `${type === "application/pdf" ? "PDF" : extension?.toUpperCase() ?? "Text"}, ${size}`;
}
