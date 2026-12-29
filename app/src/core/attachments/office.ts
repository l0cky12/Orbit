import type { FileEntry } from "@zip.js/zip.js/lib/zip-core-native.js";
import { SaxesParser } from "saxes";
import type { ChosenFile } from "./files";

export const isOffice = (name: string) => /\.(docx|xlsx|pptx)$/i.test(name);
const unsupported = "Unsupported or damaged Office document. Choose an unencrypted DOCX, XLSX or PPTX.";
const protectedFile = "Protected Office document. Choose an unlocked copy.";
const limit = "Office preview limit exceeded (5 MB file, 16 MB expanded, 512 parts, 2,000 locations or 100,000 characters).";

interface Part {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: Part[];
}

function parse(xml: string) {
  const root: Part = { tag: "", attrs: {}, text: "", children: [] };
  const stack = [root];
  let count = 0;
  const parser = new SaxesParser();
  parser.on("doctype", () => { throw Error(unsupported); });
  parser.on("opentag", ({ name, attributes }) => {
    if (++count > 60_000 || stack.length > 64) throw Error(limit);
    const node: Part = { tag: name.split(":").at(-1)!, attrs: attributes, text: "", children: [] };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  const append = (value: string) => { stack.at(-1)!.text += value; };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => { stack.pop(); });
  parser.write(xml).close();
  return root.children[0]!;
}

function* all(node: Part, tag: string): Generator<Part> {
  for (const child of node.children) {
    if (child.tag === tag) yield child;
    else yield* all(child, tag);
  }
}

const runs = (node: Part) => Array.from(all(node, "t"), (t) => t.text).join("");
const paragraphs = (node: Part) => Array.from(all(node, "p"), runs).join("\n");
const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (n) => n.toString(16).padStart(2, "0")).join("");

export interface Excerpt { location: string; text: string }
export interface Office {
  source: ChosenFile;
  hash: string;
  rows: Excerpt[];
  skipped: string[];
  selected: number[];
}

async function extract(source: ChosenFile, bytes: Uint8Array<ArrayBuffer>): Promise<Office> {
  const { ZipReader, Uint8ArrayReader } = await import("@zip.js/zip.js/lib/zip-core-native.js");
  const archive = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkSignature: true });
  const parts = new Map<string, FileEntry>();
  let expanded = 0;
  let actual = 0;
  let entries = 0;
  const skipped = new Set(["Text only. Formatting, graphics, comments, embedded files and external links are omitted."]);
  for await (const entry of archive.getEntriesGenerator()) {
    expanded += entry.uncompressedSize;
    if (++entries > 512 || expanded > 16_000_000) throw Error(limit);
    if (entry.encrypted) throw Error(protectedFile);
    if (entry.directory) continue;
    if (parts.has(entry.filename)) throw Error(unsupported);
    parts.set(entry.filename, entry);
    if (/vbaProject\.bin$/i.test(entry.filename)) skipped.add("Macros skipped.");
    if (/^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(entry.filename)) skipped.add("Speaker notes skipped.");
  }
  async function read(path: string) {
    const entry = parts.get(path);
    if (!entry || ![0, 8].includes(entry.compressionMethod)) throw Error(unsupported);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let xml = "";
    await entry.getData(new WritableStream<Uint8Array>({
      write(chunk) {
        actual += chunk.byteLength;
        if (actual > 16_000_000) throw Error(limit);
        xml += decoder.decode(chunk, { stream: true });
      },
    }));
    return parse(xml + decoder.decode());
  }

  const rows: Excerpt[] = [];
  let chars = 0;
  function add(location: string, text: string) {
    if (!text.trim()) return;
    chars += location.length + text.length;
    if (rows.length >= 2000 || chars > 100_000) throw Error(limit);
    rows.push({ location, text });
  }

  // Follow only internal sheet and slide relationships, in display order.
  async function ordered(main: string, tag: string, folder: string) {
    const [base, file] = main.split("/");
    const doc = await read(main);
    const rels = await read(base + "/_rels/" + file + ".rels");
    const paths = new Map<string, string>();
    for (const { attrs } of all(rels, "Relationship")) {
      if (!attrs.Id || !attrs.Target || attrs.TargetMode === "External") continue;
      const path = attrs.Target.startsWith("/") ? attrs.Target.slice(1) : base + "/" + attrs.Target;
      if (path.startsWith(base + "/" + folder + "/") && !path.includes("..")) paths.set(attrs.Id, path);
    }
    return Array.from(all(doc, tag), ({ attrs }) => ({ attrs, path: paths.get(attrs["r:id"] ?? "") }));
  }

  if (/\.docx$/i.test(source.name)) {
    const doc = await read("word/document.xml");
    const body = doc.children.find((n) => n.tag === "body");
    if (!body) throw Error(unsupported);
    skipped.add("Headers, footers, footnotes and nested tables omitted.");
    let paragraph = 0;
    let table = 0;
    for (const item of body.children) {
      if (item.tag === "p") add("Paragraph " + ++paragraph, runs(item));
      else if (item.tag === "tbl") {
        table++;
        let row = 0;
        for (const tr of item.children.filter((n) => n.tag === "tr")) {
          const cells = tr.children.filter((n) => n.tag === "tc");
          add("Table " + table + " row " + ++row, cells.map((c) => c.children.filter((n) => n.tag === "p").map(runs).join("\n")).join(" | "));
        }
      } else if (item.tag !== "sectPr") skipped.add("Unsupported document sections skipped.");
    }
  } else if (/\.xlsx$/i.test(source.name)) {
    const shared = parts.has("xl/sharedStrings.xml") ? Array.from(all(await read("xl/sharedStrings.xml"), "si"), runs) : [];
    skipped.add("Raw values only. Dates may appear as numbers. Merged cells use the upper-left value.");
    for (const { attrs, path } of await ordered("xl/workbook.xml", "sheet", "worksheets")) {
      if (!path || !attrs.name || (attrs.state && attrs.state !== "visible")) {
        skipped.add("Hidden or unsupported sheets skipped.");
        continue;
      }
      const sheet = await read(path);
      const merges = new Map<string, string>();
      for (const { attrs: merge } of all(sheet, "mergeCell")) {
        if (merge.ref) merges.set(merge.ref.split(":")[0]!, merge.ref);
      }
      let formulas = 0;
      for (const cell of all(sheet, "c")) {
        const { r, t } = cell.attrs;
        if (!r || !/^[A-Z]{1,3}\d+$/.test(r)) { skipped.add("Unaddressed cells skipped."); continue; }
        if (cell.children.some((n) => n.tag === "f")) { formulas++; continue; }
        const raw = cell.children.find((n) => n.tag === "v")?.text;
        const value = t === "inlineStr" ? runs(cell) : t === "s" ? shared[Number(raw)] : raw;
        if (value !== undefined) add(attrs.name + "!" + (merges.get(r) ?? r), value);
        else if (t === "s") skipped.add("Missing shared strings skipped.");
      }
      if (formulas) skipped.add(attrs.name + ": skipped " + formulas + " formula cells including cached results.");
    }
  } else {
    let index = 0;
    for (const { path } of await ordered("ppt/presentation.xml", "sldId", "slides")) {
      const location = "Slide " + ++index;
      if (!path) { skipped.add(location + " unavailable."); continue; }
      const slide = await read(path);
      const text = paragraphs(slide);
      if (slide.attrs.show === "0" || !text.trim()) skipped.add(location + " hidden or without text.");
      else add(location, text);
    }
  }
  await archive.close();
  return { source, hash: await digest(bytes), rows, skipped: [...skipped], selected: [] };
}

export async function previewOffice(source: ChosenFile) {
  if (source.size > 5_000_000) throw Error(limit);
  const bytes = new Uint8Array(await source.slice(0, 5_000_001).arrayBuffer());
  if (bytes.length > 5_000_000) throw Error(limit);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw Error(protectedFile);
  try {
    return await extract(source, bytes);
  } catch (error) {
    if (error instanceof Error && [limit, protectedFile].includes(error.message)) throw error;
    throw Error(unsupported);
  }
}

export function selection({ source, hash, rows, selected }: Office) {
  if (!selected.length) return "";
  return JSON.stringify({ source: source.name, revision: hash.slice(0, 16), excerpts: rows.filter((_, i) => selected.includes(i)) });
}

export async function checkedSelection(office: Office) {
  const text = selection(office);
  if (!text) throw Error("Select text from " + office.source.name + " or remove it before sending.");
  try {
    if (await digest(new Uint8Array(await office.source.slice(0, 5_000_001).arrayBuffer())) === office.hash) return text;
  } catch { /* A File can become unreadable after an edit. */ }
  throw Error(office.source.name + " changed or is unavailable. Remove it and choose the file again.");
}
