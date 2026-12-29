import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

const { itemsOf } = await load("/src/core/library/rows.ts");
const { createLibrary } = await load("/src/core/library/store.ts");
const { groupsOf } = await load("/src/components/details/groups.ts");
const { LibraryNotice } = await load("/src/components/details/LibraryNotice.tsx");
const { FilePreview } = await load("/src/components/dialogs/FilePreview.tsx");

const NOW = new Date(2026, 6, 20, 15).getTime();
const daysBack = (days) => new Date(2026, 6, 20 - days, 9).toISOString();
const file = (path, type, size, days) => ({ path, type, size, modifiedAt: daysBack(days) });

const files = [
  file("notes/plan.md", "text/markdown", 1, 9),
  file("charts/cost.png", "image/png", 2_345_678, 1),
  file("archive/plan.md", "text/markdown", 640, 3),
  file("data.csv", "text/csv", 12_400, 0),
  file("Makefile", "application/octet-stream", 0, 0),
];
const items = itemsOf(files, NOW);
const sort = { by: "Date", order: "Descending", group: "None" };
const choice = { query: "", filter: "all", sort };
const shown = (change) => Object.fromEntries([...groupsOf(items, { ...choice, ...change })].map(([name, rows]) => [name, rows.map(({ path }) => path)]));

const troubleOf = ({ kind, message }) => ({ reason: message, isUnreachable: kind === "unreachable" });
const render = (component, props) => renderToStaticMarkup(createElement(component, props));

test("a workspace file becomes a row with its name, type, size and age", () => {
  const { path, name, type, filter, size, group } = items.find((item) => item.path === "charts/cost.png");
  assert.deepEqual({ path, name, type, filter, size, group }, { path: "charts/cost.png", name: "cost.png", type: "Image", filter: "media", size: "2.3 MB", group: "Yesterday" });
  const rows = Object.fromEntries(items.map((item) => [item.path, [item.type, item.filter, item.size, item.group]]));
  assert.deepEqual(rows["notes/plan.md"], ["Page", "pages", "1 byte", "Older"]);
  assert.deepEqual(rows["archive/plan.md"], ["Page", "pages", "640 bytes", "Last 7 days"]);
  assert.deepEqual(rows["data.csv"], ["CSV", "files", "12 KB", "Today"]);
  assert.deepEqual(rows.Makefile.slice(0, 3), ["File", "files", "0 bytes"]);
});

test("a size never rounds up to a thousand of its unit", () => {
  const sizeOf = (bytes) => itemsOf([file("a", "text/plain", bytes, 0)], NOW)[0].size;
  assert.deepEqual([999, 1000, 999_499, 999_500, 999_949_999, 999_950_000].map(sizeOf), ["999 bytes", "1 KB", "999 KB", "1.0 MB", "999.9 MB", "1.0 GB"]);
});

test("files are listed newest first, and by name or oldest first on request", () => {
  assert.deepEqual(shown({})[""].slice(-3), ["charts/cost.png", "archive/plan.md", "notes/plan.md"]);
  assert.deepEqual(shown({ sort: { ...sort, order: "Ascending" } })[""].slice(0, 3), ["notes/plan.md", "archive/plan.md", "charts/cost.png"]);
  const byName = (order) => shown({ sort: { ...sort, by: "Name", order } })[""];
  assert.deepEqual(byName("Ascending"), ["charts/cost.png", "data.csv", "Makefile", "archive/plan.md", "notes/plan.md"]);
  assert.deepEqual(byName("Descending"), ["archive/plan.md", "notes/plan.md", "Makefile", "data.csv", "charts/cost.png"]);
});

test("a search looks in the name and the folder, and works together with a filter", () => {
  assert.deepEqual(shown({ query: " PLAN " }), { "": ["archive/plan.md", "notes/plan.md"] });
  assert.deepEqual(shown({ query: "notes/" }), { "": ["notes/plan.md"] });
  assert.deepEqual(shown({ filter: "media" }), { "": ["charts/cost.png"] });
  assert.deepEqual(shown({ query: "plan", filter: "files" }), {});
});

test("files are grouped by age or by type", () => {
  assert.deepEqual(Object.keys(shown({ sort: { ...sort, group: "Time" } })), ["Today", "Yesterday", "Last 7 days", "Older"]);
  assert.deepEqual(shown({ sort: { ...sort, group: "Type" } }).Page, ["archive/plan.md", "notes/plan.md"]);
});

test("the list follows the workspace after a refresh and after a file is deleted", async () => {
  let kept = files;
  const library = createLibrary(
    {
      listLibraryFiles: async () => ({ files: kept, truncated: false }),
      deleteLibraryFile: async (path) => { kept = kept.filter((each) => each.path !== path); },
    },
    troubleOf,
  );
  const paths = () => library.get().items.map(({ path }) => path);
  assert.equal(library.get().items, null);
  await library.refresh();
  assert.equal(paths().length, 5);
  kept = [...kept, file("new.txt", "text/plain", 3, 0)];
  await library.refresh();
  assert.ok(paths().includes("new.txt"));
  await library.remove("notes/plan.md");
  assert.ok(!paths().includes("notes/plan.md"));
  assert.ok(paths().includes("archive/plan.md"));
});

test("a slow answer does not replace a later one", async () => {
  const answers = [];
  const library = createLibrary({ listLibraryFiles: () => new Promise((resolve) => answers.push(resolve)) }, troubleOf);
  const first = library.refresh();
  const second = library.refresh();
  answers[1]({ files: [files[0]], truncated: false });
  await second;
  answers[0]({ files, truncated: true });
  await first;
  assert.equal(library.get().items.length, 1);
  assert.equal(library.get().truncated, false);
});

test("a failed refresh says why, and the next one clears it", async () => {
  let isDown = true;
  const library = createLibrary(
    {
      listLibraryFiles: async () => {
        if (isDown) throw { kind: "unreachable", message: "agentd is not running" };
        return { files, truncated: false };
      },
      deleteLibraryFile: () => Promise.reject(new Error("refused")),
    },
    troubleOf,
  );
  await library.refresh();
  assert.deepEqual(library.get().trouble, { reason: "agentd is not running", isUnreachable: true });
  isDown = false;
  await library.refresh();
  assert.equal(library.get().trouble, null);
  await assert.rejects(library.remove("data.csv"), /refused/);
  assert.equal(library.get().items.length, 5);
});

test("the Library shows the files, or tells an empty workspace, a cut list and a missing agentd apart", () => {
  const notice = (state) => render(LibraryNotice, { items: [], truncated: false, trouble: null, onRetry() {}, children: (shown) => `${shown.length} files`, ...state });
  assert.match(notice({}), /Nothing here yet/);
  assert.match(notice({ items: null }), /Loading files/);
  assert.equal(notice({ items }), "5 files");
  assert.match(notice({ items, truncated: true }), /more files than the Library can list.*not shown.*5 files/);
  assert.match(notice({ truncated: true }), /more files than the Library can list/);
  assert.doesNotMatch(notice({ truncated: true }), /Nothing here yet|0 files/);
  const down = notice({ items, trouble: { reason: "agentd took too long", isUnreachable: true } });
  assert.match(down, /role="alert"/);
  assert.match(down, /Skydocked cannot reach agentd.*when agentd is running.*Try again/);
  assert.doesNotMatch(down, /took too long/);
  const failed = notice({ trouble: { reason: "the disk failed", isUnreachable: false } });
  assert.match(failed, /Skydocked cannot read the workspace.*the disk failed.*Try again/);
  assert.doesNotMatch(failed, /agentd/);
});

test("a preview shows the real text or image, and says when there is more or nothing to show", () => {
  const preview = (type, body) => render(FilePreview, { file: file("a/b.x", type, 5, 0), preview: body });
  const text = preview("text/html", { kind: "text", text: "<script>alert(1)</script>", truncated: false });
  assert.match(text, /&lt;script&gt;alert\(1\)/);
  assert.doesNotMatch(text, /only the start/);
  assert.match(preview("text/plain", { kind: "text", text: "a", truncated: true }), /only the start of the file/);
  assert.match(preview("text/plain", { kind: "text", text: "", truncated: false }), /This file is empty/);
  assert.match(preview("image/png", { kind: "image", data: "AAAA" }), /src="data:image\/png;base64,AAAA" alt="b.x"/);
  assert.match(preview("image/png", { kind: "none", reason: "too_large" }), /too large/);
  assert.match(preview("application/zip", { kind: "none", reason: "not_supported" }), /cannot show this type/);
});
