import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { checkFile, labelOf, messageWith, splitMessage, toBase64 } = await load("/src/core/attachments/files.ts");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.7\n%\xff\xff\n", "latin1");
const file = (name, content, size = 0) => new File([content, new Uint8Array(size)], name);
const accepted = async (chosen) => {
  const checked = await checkFile(chosen);
  assert.ok(checked.ok, checked.problem);
  return checked.file;
};
const refused = async (chosen) => (await checkFile(chosen)).problem;

test("the content of a file decides its type, not its name", async () => {
  const typeOf = async (name, content) => (await accepted(file(name, content))).type;
  assert.equal(await typeOf("shot.png", PNG), "image/png");
  assert.equal(await typeOf("photo.txt", Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(await typeOf("wave.gif", "GIF89a"), "image/gif");
  assert.equal(await typeOf("tiny.webp", "RIFF\n\n\n\nWEBPVP8 "), "image/webp");
  assert.equal(await typeOf("report.pdf", PDF), "application/pdf");
  assert.equal(await typeOf("cargo.csv", "name,count\nCafé,93"), "text/plain");
  assert.equal(await typeOf("old.csv", Buffer.from("caf\xe9,93", "latin1")), "application/octet-stream");
  assert.equal(await typeOf("song.mp3", "ID3\0"), "application/octet-stream");
  assert.equal(await typeOf("archive.png", Buffer.from([0, 255, 0])), "application/octet-stream");
  assert.equal(await typeOf("main.rs", "fn main() {}"), "text/plain");
  assert.equal(await typeOf("notes.md", "#" + "é".repeat(5_000)), "text/plain");
});

test("checked metadata keeps a safe name and the ending of a recognized format", async () => {
  assert.deepEqual(await accepted(file("shot.png", PNG)), { name: "shot.png", type: "image/png", size: PNG.length });
  assert.equal((await accepted(file("Pasted image", PNG))).name, "Pasted image.png");
  assert.equal((await accepted(file("photo.JPEG", Buffer.from([0xff, 0xd8, 0xff])))).name, "photo.JPEG");
  assert.equal((await accepted(file("Makefile", "all:"))).name, "Makefile");
  assert.equal((await accepted(file("a/b\nc\\d\u2028e.bin", "\0"))).name, "a_b_c_d_e.bin");
});

test("a refusal names the file and the reason", async () => {
  assert.equal(await refused(file("none.txt", "")), "none.txt is empty.");
  assert.equal(await refused({ name: "gone", size: 42, slice: () => new Blob() }), "gone could not be read.");
  assert.equal(await refused({ name: "folder", size: 4_096, slice: () => ({ arrayBuffer: () => Promise.reject(new Error("a folder")) }) }), "folder could not be read.");
});

test("checking up to 100 MB reads only the head and rejects larger files before reading", async () => {
  for (const [name, content, type] of [
    ["binary", "\0", "application/octet-stream"],
    ["report.pdf", PDF, "application/pdf"],
    ["rows.csv", "a,b\n", "text/plain"],
  ]) {
    const head = new Blob([content, "x".repeat(4096)]);
    const size = 100_000_000;
    const reads = [];
    const slice = (start, end) => {
      reads.push([start, end]);
      return head.slice(start, end);
    };
    assert.deepEqual(await accepted({ name, size, slice }), { name, type, size });
    assert.match(await refused({ name, size: size + 1, slice }), /is too large.*100 MB/);
    assert.deepEqual(reads, [[0, 4096]]);
  }
});

test("images above 3.75 MB keep their extension and travel as ordinary files", async () => {
  assert.equal((await accepted(file("full.png", PNG, 3_750_000 - PNG.length))).type, "image/png");
  assert.deepEqual(await accepted(file("Pasted image", PNG, 3_750_001 - PNG.length)), {
    name: "Pasted image.png", type: "application/octet-stream", size: 3_750_001,
  });
});

test("tiles use the extension or distinguish generic files from text", () => {
  const binary = { name: "archive", type: "application/octet-stream", size: "9 KB" };
  assert.equal(labelOf(binary), "File, 9 KB");
  assert.equal(labelOf({ ...binary, name: "archive.zip" }), "ZIP, 9 KB");
  assert.equal(labelOf({ ...binary, type: "text/plain" }), "Text, 9 KB");
});

test("a message names its files, and the app reads them back", async () => {
  const image = { path: "attachments/3f2a91bc/shot (1).png", file: await accepted(file("shot (1).png", PNG)) };
  const code = { path: "attachments/00000000/main.rs", file: await accepted(file("main.rs", "fn main() {}")) };
  const binary = { path: "attachments/12345678/data", file: await accepted(file("data", "\0")) };
  const files = [
    { path: image.path, name: "shot (1).png", type: "image/png", size: "70 bytes" },
    { path: code.path, name: "main.rs", type: "text/plain", size: "12 bytes" },
    { path: binary.path, name: "data", type: "application/octet-stream", size: "1 byte" },
  ];
  assert.deepEqual(splitMessage(messageWith(" Look at\n\nthese ", [image, code, binary])), { text: "Look at\n\nthese", files });
  assert.deepEqual(splitMessage(messageWith("", [image, code, binary])), { text: "", files });
});

test("only whole lines at the end of a message are files", () => {
  const line = "Attached file: attachments/3f2a91bc/shot.png (image/png, 70 bytes)";
  for (const md of ["Hello", "", `${line}\n\nWhat is this?`, `See ${line}`, `${line.replace("image/png", "video/mp4")}`, `${line.replace("attachments/3f2a91bc", "/etc")}`])
    assert.deepEqual(splitMessage(md), { text: md, files: [] });
});

test("a refused message in the draft keeps its files when newer text follows it", async () => {
  const [first, second] = ["1.txt", "2.txt"].map((name) => `Attached file: attachments/3f2a91bc/${name} (text/plain, 1 byte)`);
  const added = { path: "attachments/3f2a91bc/2.txt", file: await accepted(file("2.txt", "x")) };
  assert.equal(messageWith(`Look at this\n\n${first}\nAnd that`, []), `Look at this\n\nAnd that\n\n${first}`);
  assert.equal(messageWith(`${first}\nAnd that`, [added]).split("\n\n").at(-1), `${first}\n${second}`);
  assert.equal(messageWith("  No files\n", []), "  No files\n");
  const quoted = `The log says:\n${first}\nWhy?\n\n\`\`\`\n${first}\n\`\`\``;
  assert.equal(messageWith(quoted, []), quoted);
  assert.equal(messageWith(quoted, [added]), `${quoted}\n\n${second}`);
  const fenced = `\`\`\`\nThe log\n\n${first}\n\`\`\`\nWhy?`;
  assert.equal(messageWith(fenced, []), fenced);
  assert.equal(messageWith(`${fenced}\n\n${first}\nAnd that`, []), `${fenced}\n\nAnd that\n\n${first}`);
});

function replaceNativeEncoder(t, encode) {
  const prototype = Uint8Array.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "toBase64");
  t.after(() => {
    delete prototype.toBase64;
    if (descriptor) Object.defineProperty(prototype, "toBase64", descriptor);
  });
  if (encode) Object.defineProperty(prototype, "toBase64", { value: encode, configurable: true });
  else delete prototype.toBase64;
}

test("portable Base64 encodes only the binary view and preserves padding", (t) => {
  replaceNativeEncoder(t);
  const bytes = Uint8Array.from({ length: 32_775 }, (_, index) => index % 256);
  for (const length of [0, 32_768, 32_769, 32_770]) {
    const view = bytes.subarray(3, 3 + length);
    assert.equal(toBase64(view), Buffer.from(view).toString("base64"));
  }
});

test("native Base64 receives the binary view with default options", (t) => {
  const view = Uint8Array.of(0xaa, 0xff, 0x00, 0xbb).subarray(1, 3);
  replaceNativeEncoder(t, function (...args) {
    assert.equal(this, view);
    assert.deepEqual(args, []);
    return Buffer.from(this).toString("base64");
  });
  assert.equal(toBase64(view), "/wA=");
});
