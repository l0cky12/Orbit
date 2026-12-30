import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { previewOffice, checkedSelection } from "../src/core/attachments/office.ts";

async function sample(ext, parts) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  for (const [name, xml] of Object.entries(parts)) await zip.add(name, new TextReader(xml));
  return new File([await zip.close()], "demo." + ext);
}

const word = () => sample("docx", {
  "word/document.xml": "<document><body><p><t>Lighthouse 72</t></p><tbl><tr><tc><p><t>Harbor 46</t></p></tc></tr></tbl></body></document>",
  "word/vbaProject.bin": "not loaded",
});

test("the composer attaches whole Office files by default and keeps excerpt selection local", async (t) => {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false, server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true }, appType: "custom",
    plugins: [{
      name: "mock-chat",
      enforce: "pre",
      load(id) {
        if (id.endsWith("/ui/actions.ts")) return "export const requests = [], isReady = () => true, sendMessage = text => requests.push(text), focusComposer = () => {}";
        if (id.endsWith("/ui/session.ts")) return "export const currentBot = () => ({id:state.selected}), state = {selected:'b', drafts:{a:'Read',b:'Read'}, replyTargets:{}}, view = {get: () => state}";
        if (id.endsWith("/ui/interview.ts")) return "export const isInterviewing = () => false";
        if (id.endsWith("/ui/overlay-state.ts")) return "export const toast = message => {throw Error(message)}";
        if (id.endsWith("/native/documents.ts")) return "export const isMainWindow = true";
        if (id.endsWith("/native/bridge.ts")) return "export const isNative=true, saved=[], shell={saveAttachment: (name, bytes) => {saved.push(bytes); return 'attachments/12345678/'+name}}, troubleOf=String, listenForFiles=()=>{}";
        if (id.endsWith("/chat/scrolling.ts")) return "export const scroller = () => null";
      },
    }],
  });
  t.after(() => server.close());
  const chat = await server.ssrLoadModule("/src/components/chat/attachments.ts");
  const { pending } = await server.ssrLoadModule("/src/core/attachments/pending.ts");
  const { requests } = await server.ssrLoadModule("/src/ui/actions.ts");
  const file = await word();
  const before = await file.arrayBuffer();
  const { saved } = await server.ssrLoadModule("/src/native/bridge.ts");
  await chat.attachFiles("b", [file]);
  await chat.sendWithFiles("b", "Read");
  assert.deepEqual(saved, [new Uint8Array(before)]);
  assert.match(requests.shift(), /Attached file: attachments\/12345678\/demo.docx/);
  const { state } = await server.ssrLoadModule("/src/ui/session.ts");
  state.selected = "a";
  await chat.attachFiles("a", [file], "excerpts");
  const item = pending.get().files.a[0];
  assert.deepEqual(item.office.rows, [{ location: "Paragraph 1", text: "Lighthouse 72" }, { location: "Table 1 row 1", text: "Harbor 46" }]);
  assert.match(item.office.skipped.join(), /Macros/);
  await assert.rejects(chat.sendWithFiles("a", "Read"), /Select text/);
  chat.selectOffice("a", item, [1]);
  assert.deepEqual(requests, []);
  const files = pending.get().files.a;
  for (const target of ["t2", null]) {
    state.replyTargets.a = "t1";
    const sending = chat.sendWithFiles("a", "Read");
    state.replyTargets.a = target;
    await assert.rejects(sending, /reply.*send again/i);
    assert.equal(state.replyTargets.a, target);
    assert.equal(state.drafts.a, "Read");
    assert.equal(pending.get().files.a, files);
    assert.deepEqual(requests, []);
  }
  await chat.sendWithFiles("a", "Read");
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].split("\n\n")[1]).excerpts, [item.office.rows[1]]);
  assert.doesNotMatch(requests[0], /Lighthouse|Attached file/);
  assert.deepEqual(await file.arrayBuffer(), before);
  assert.equal(saved.length, 1);
});

test("shared strings, merged ranges and skipped formulas", async () => {
  const book = await sample("xlsx", {
    "xl/workbook.xml": '<workbook><sheet name="Cargo" r:id="s"/></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="s" Target="worksheets/sheet7.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Maple 93</t></si></sst>",
    "xl/worksheets/sheet7.xml": '<sheet><c r="B3" t="s"><v>0</v></c><c r="D7" t="inlineStr"><is><t>Cedar 18</t></is></c><c r="A1"><f>1+1</f><v>2</v></c><mergeCell ref="D7:E7"/></sheet>',
  });
  const result = await previewOffice(book);
  assert.deepEqual(result.rows, [{ location: "Cargo!B3", text: "Maple 93" }, { location: "Cargo!D7:E7", text: "Cedar 18" }]);
  assert.match(result.skipped.join(), /1 formula/);
});

test("slide display order excludes notes and external relationships", async () => {
  const deck = await sample("pptx", {
    "ppt/presentation.xml": '<presentation><sldId r:id="b"/><sldId r:id="a"/><sldId r:id="x"/></presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/><Relationship Id="x" TargetMode="External" Target="https://example.invalid"/></Relationships>',
    "ppt/slides/slide2.xml": "<sld><p><t>North 51</t></p></sld>",
    "ppt/slides/slide1.xml": "<sld><p><t>South 29</t></p></sld>",
    "ppt/notesSlides/notesSlide1.xml": "<notes>Private</notes>",
  });
  const result = await previewOffice(deck);
  assert.deepEqual(result.rows, [{ location: "Slide 1", text: "North 51" }, { location: "Slide 2", text: "South 29" }]);
  assert.match(result.skipped.join(), /notes/);
});

test("reject changed, protected, oversized and unsupported documents", async () => {
  const result = await previewOffice(await word());
  await assert.rejects(checkedSelection({ ...result, selected: [0], source: new File(["changed"], "demo.docx") }), /changed/);
  await assert.rejects(previewOffice(new File([Uint8Array.of(208, 207)], "demo.xlsx")), /Protected/);
  const oversized = new Uint8Array(await (await word()).arrayBuffer());
  const central = oversized.findIndex((_, i) => new DataView(oversized.buffer).getUint32(i, true) === 0x02014b50);
  new DataView(oversized.buffer).setUint32(central + 24, 16_000_001, true);
  await assert.rejects(previewOffice(new File([oversized], "large.docx")), /limit/);
  await assert.rejects(previewOffice({ size: 5_000_001 }), /limit/);
  await assert.rejects(previewOffice(await sample("docx", { "word/document.xml": "<!DOCTYPE x><x/>" })), /Unsupported/);
  await assert.rejects(previewOffice(await sample("docx", { "word/document.xml": "<document><body><p><t>" + "x".repeat(100001) + "</t></p></body></document>" })), /limit/);
});
