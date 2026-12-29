import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { checkFile, messageWith, splitMessage, toBase64 } = await load("/src/core/attachments/files.ts");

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
  assert.equal(await typeOf("cargo.csv", "name,count\nMaple,93"), "text/plain");
  assert.equal(await typeOf("main.rs", "fn main() {}"), "text/plain");
  assert.equal(await typeOf("notes.md", "é".repeat(5_000)), "text/plain");
});

test("a file keeps its content and name, and gets the ending of its type", async () => {
  assert.deepEqual(await accepted(file("shot.png", PNG)), { name: "shot.png", type: "image/png", size: PNG.length, data: PNG.toString("base64") });
  assert.equal((await accepted(file("Pasted image", PNG))).name, "Pasted image.png");
  assert.equal((await accepted(file("photo.JPEG", Buffer.from([0xff, 0xd8, 0xff])))).name, "photo.JPEG");
  assert.equal((await accepted(file("Makefile", "all:"))).name, "Makefile");
  assert.equal((await accepted(file("a/b\nc.txt", "x"))).name.includes("\n"), false);
});

test("a refusal names the file and the reason", async () => {
  assert.equal(await refused(file("song.mp3", "ID3\0")), "song.mp3 can't be attached. Use an image (PNG, JPEG, GIF or WebP), a PDF or a text file.");
  assert.match(await refused(file("late.bin", "x".repeat(5_000), 1)), /^late\.bin can't be attached/);
  assert.match(await refused(file("old.txt", Buffer.from("caf\xe9", "latin1"))), /^old\.txt can't be attached/);
  assert.equal(await refused(file("none.txt", "")), "none.txt is empty.");
  assert.equal(await refused({ name: "folder", size: 4_096, slice: () => ({ arrayBuffer: () => Promise.reject(new Error("a folder")) }) }), "folder could not be read.");
});

test("each kind of file has its own size limit", async () => {
  assert.match(await refused(file("big.png", PNG, 3_750_000)), /^big\.png is too large \(.+\)\. Images can be up to 3\.75 MB\.$/);
  assert.match(await refused(file("big.pdf", PDF, 10_000_000)), /^big\.pdf is too large \(.+\)\. PDFs can be up to 10 MB\.$/);
  assert.match(await refused(file("big.log", "x".repeat(1_000_001))), /^big\.log is too large \(.+\)\. Text files can be up to 1 MB\.$/);
  assert.equal((await accepted(file("full.png", PNG, 3_750_000 - PNG.length))).size, 3_750_000);
});

test("a message names its files, and the app reads them back", async () => {
  const image = { path: "attachments/3f2a91bc/shot (1).png", file: await accepted(file("shot (1).png", PNG)) };
  const code = { path: "attachments/00000000/main.rs", file: await accepted(file("main.rs", "fn main() {}")) };
  const files = [
    { path: image.path, name: "shot (1).png", type: "image/png", size: "70 bytes" },
    { path: code.path, name: "main.rs", type: "text/plain", size: "12 bytes" },
  ];
  assert.deepEqual(splitMessage(messageWith(" Look at\n\nthese ", [image, code])), { text: "Look at\n\nthese", files });
  assert.deepEqual(splitMessage(messageWith("", [image, code])), { text: "", files });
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

test("an encoder failure uses the existing file read error", async (t) => {
  replaceNativeEncoder(t, () => { throw new Error("encoding failed"); });
  assert.equal(await refused(file("report.pdf", PDF)), "report.pdf could not be read.");
});
