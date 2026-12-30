import { isOffice, previewOffice, type Excerpt } from "../../core/attachments/office";
import { shell } from "../../native/bridge";

export type DocumentPreview = { kind: "page"; src: string } | { kind: "excerpt"; text: string };

export const isDocument = (name: string) => isOffice(name) || /\.(pdf|zip)$/i.test(name);
export const hasThumbnail = (type: string) => /^(Image|Video|Page|CSV|HTML?|JSON|CSS|JS|PDF|DOCX|XLSX|PPTX|ZIP)$/i.test(type);

// Only read metadata. Never extract files or follow links in an archive.
async function archive(bytes: Uint8Array) {
  const { ZipReader, Uint8ArrayReader } = await import("@zip.js/zip.js/lib/zip-core-native.js");
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  const names: string[] = [];
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (names.length === 100) {
        names.push("…");
        break;
      }
      names.push(entry.filename.slice(0, 256));
    }
  } finally {
    await reader.close();
  }
  return names.join("\n");
}

// Reuse the Office reader's limits and its handling of formulas and protected files.
function firstSheet(rows: Excerpt[]) {
  const sheet = rows[0]?.location.split("!")[0];
  const lines = new Map<string, string[]>();
  for (const { location, text } of rows) {
    const cell = /^(.*)!([A-Z])(\d+)/.exec(location);
    if (!cell || cell[1] !== sheet) continue;
    const index = cell[2]!.charCodeAt(0) - 65;
    const row = lines.get(cell[3]!) ?? [];
    row[index] = text.replace(/[\t\n]/g, " ");
    lines.set(cell[3]!, row);
    if (lines.size > 100) break;
  }
  return Array.from(lines.values(), (row) => row.join("\t")).join("\n");
}

async function firstPage(bytes: Uint8Array, edge: number) {
  const pdf = await import("pdfjs-dist");
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url&no-inline");
  // Load the packaged worker only for PDFs. Never resolve URLs from the document.
  const port = new Worker(workerUrl, { type: "module" });
  const worker = pdf.PDFWorker.create({ port });
  const task = pdf.getDocument({ data: bytes, worker, useWorkerFetch: false, useWasm: false, maxImageSize: 16_000_000 });
  // A missing or blocked worker must not permanently occupy a thumbnail slot.
  let timeout: number | undefined;
  const unavailable = new Promise<never>((_, reject) => {
    const fail = () => reject(new Error("PDF preview unavailable"));
    port.addEventListener("error", fail, { once: true });
    timeout = window.setTimeout(fail, 15000);
  });
  try {
    const doc = await Promise.race([task.promise, unavailable]);
    const page = await Promise.race([doc.getPage(1), unavailable]);
    const bounds = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: edge / Math.max(bounds.width, bounds.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await Promise.race([page.render({ canvas, viewport, background: "white" }).promise, unavailable]);
    return canvas.toDataURL();
  } finally {
    window.clearTimeout(timeout);
    void task.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}

export async function documentPreview(path: string, small = false): Promise<DocumentPreview> {
  const data = await shell.libraryDocument(path);
  if (/\.pdf$/i.test(path)) return { kind: "page", src: await firstPage(new Uint8Array(data), small ? 120 : 1280) };
  if (/\.zip$/i.test(path)) return { kind: "excerpt", text: await archive(new Uint8Array(data)) };
  const { rows } = await previewOffice(new File([data], path.split("/").at(-1)!));
  const text = /\.xlsx$/i.test(path) ? firstSheet(rows) : rows.map((row) => row.text).join("\n");
  return { kind: "excerpt", text };
}

// Parse HTML in an inert template. Draw only text, never execute scripts or load embedded resources.
function pageText(source: string) {
  const template = document.createElement("template");
  template.innerHTML = source;
  const root = template.content;
  root.querySelectorAll("style,script,template,noscript").forEach((el) => el.remove());
  root.querySelectorAll("br,p,div,h1,h2,h3,li,title,tr").forEach((el) => el.after("\n"));
  return root.textContent ?? "";
}

export function textThumbnail(type: string, source: string): string | undefined {
  const html = /^HTML?$/.test(type);
  const table = type === "CSV" || type === "XLSX";
  const code = /^(JSON|JS|CSS)$/.test(type);
  const input = source.slice(0, 12000);
  const lines = (html ? pageText(input) : input).split(/\r?\n/).filter((s) => s.trim()).slice(0, 10);
  if (!lines.length) return;
  const canvas = document.createElement("canvas");
  canvas.width = 120;
  canvas.height = table || html || type === "PPTX" ? 96 : 134;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const tone = type === "XLSX" ? "#157349" : html ? "#594299" : type === "PPTX" ? "#ac4830" : type === "ZIP" ? "#936119" : "#28628b";
  ctx.fillStyle = code ? "#17263e" : "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!code) {
    ctx.fillStyle = tone;
    ctx.fillRect(0, 0, 120, table ? 15 : 21);
  }
  lines.forEach((line, i) => {
    if (table) {
      const y = i * 13 + 2;
      if (i % 2) {
        ctx.fillStyle = "#e2ecf4";
        ctx.fillRect(0, y, 120, 13);
      }
      ctx.fillStyle = i ? "#243957" : "#fff";
      ctx.font = "8px sans-serif";
      const cells = line.split(type === "CSV" ? /[,;]/ : "\t").slice(0, 4);
      const width = 120 / cells.length;
      cells.forEach((value, j) => ctx.fillText(value.trim().slice(0, 12), 3 + width * j, y + 9, width - 5));
    } else {
      ctx.fillStyle = code ? (i % 2 ? "#ffc08e" : "#9cd6ff") : i ? "#284461" : "white";
      ctx.font = i || code ? "8px monospace" : "bold 11px sans-serif";
      ctx.fillText(line.slice(0, 26), 6, 15 + i * 12, 108);
    }
  });
  return canvas.toDataURL();
}
