import { useEffect, type ClipboardEvent } from "react";
import { checkFile, dataUrl, MAX_FILES, messageWith, type ChosenFile, type SentFile } from "../../core/attachments/files";
import { adding, pending, type PendingFile, type OfficeFile, type SavedFile } from "../../core/attachments/pending";
import { isOffice, previewOffice, checkedSelection } from "../../core/attachments/office";
import { findFile, forgetFile, keepFile } from "../../core/attachments/store";
import { useStore } from "../../lib/store";
import { isNative, listenForFiles, shell, troubleOf, type DroppedFile, type PickerUpload } from "../../native/bridge";
import { isMainWindow } from "../../native/documents";
import { focusComposer, isReady, sendMessage } from "../../ui/actions";
import { isInterviewing } from "../../ui/interview";
import { currentBot, view } from "../../ui/session";
import { toast } from "../../ui/overlay-state";
import { scroller } from "./scrolling";

export const PICKER_ID = { files: "attach-files", excerpts: "select-office-text" };
type Mode = keyof typeof PICKER_ID | "picker";

const NONE: readonly PendingFile[] = [];
const MAX_PROBLEMS = 3;
const MAX_UPLOADS = 3;
const NEAR_END = 40;

const pendingFor = (botId: string) => pending.get().files[botId] ?? NONE;
const setPending = (botId: string, files: readonly PendingFile[]) => pending.set({ files: { ...pending.get().files, [botId]: files } });

export const usePending = (botId: string) => useStore(pending, ({ files }) => files[botId] ?? NONE);

function deleteCopy({ path, file }: SavedFile) {
  const deleting: Promise<unknown> = isNative ? shell.deleteLibraryFile(path) : forgetFile(path);
  deleting.catch((error) => toast(`The copy of ${file.name} was not deleted. ${troubleOf(error)}`));
}

type Chosen = readonly (ChosenFile | Promise<ChosenFile>)[];

// Validation can still refuse a file, so the shell treats the count as a hint.
function pickerBatch(files: Chosen) {
  const count = files.filter((file) => "name" in file && file.size > 0).length;
  return count > 1 ? { id: crypto.randomUUID(), count } : undefined;
}

async function prepare(chosen: Chosen[number], isReset: () => boolean, mode: Mode, picker?: PickerUpload): Promise<PendingFile | string | undefined> {
  const file = await chosen;
  if (isReset()) return;
  if (mode === "excerpts") {
    if (!isOffice(file.name)) return "Choose a DOCX, XLSX or PPTX to select text.";
    try {
      return { path: crypto.randomUUID(), file, office: await previewOffice(file) };
    } catch (error) {
      return file.name + ": " + troubleOf(error);
    }
  }
  const checked = await checkFile(file);
  if (!checked.ok) return checked.problem;
  if (isReset()) return;
  try {
    const data = file.slice(0);
    const bytes = isNative ? new Uint8Array(await data.arrayBuffer()) : null;
    if (isReset()) return;
    const path = bytes ? await shell.saveAttachment(checked.file.name, bytes, picker) : await keepFile(checked.file, data);
    return { path, file: checked.file };
  } catch (error) {
    return `${file.name} could not be saved. ${troubleOf(error)}`;
  }
}

async function addFiles(botId: string, chosen: Chosen, resets: number, mode: Mode) {
  const isReset = () => pending.get().resets !== resets || !adding.has(botId);
  const problems: string[] = [];
  const uploads: ReturnType<typeof prepare>[] = [];
  let next = 0;
  while (next < chosen.length || uploads.length) {
    const slots = Math.min(MAX_UPLOADS, MAX_FILES - pendingFor(botId).length);
    const end = Math.min(chosen.length, next + slots - uploads.length);
    const pickedBatch = isNative && mode === "picker" && end - next > 1 ? pickerBatch(chosen.slice(next, end)) : undefined;
    while (!isReset() && next < end) {
      const picker = mode === "picker" ? { pickedIndex: next, pickedBatch } : undefined;
      uploads.push(prepare(chosen[next]!, isReset, mode, picker));
      next++;
    }
    if (!uploads.length) {
      if (isReset()) return;
      const file = await chosen[next++]!;
      problems.push(`${file.name} was left out. A message can have up to ${MAX_FILES} files.`);
      continue;
    }
    const result = await uploads.shift();
    if (!result) continue;
    if (typeof result === "string") problems.push(result);
    else if (!isReset()) setPending(botId, [...pendingFor(botId), result]);
    else if (!("office" in result)) deleteCopy(result);
  }
  if (isReset()) return;
  const more = problems.length - MAX_PROBLEMS;
  if (more > 0) problems.splice(MAX_PROBLEMS, more, `${more} more ${more === 1 ? "file was" : "files were"} refused.`);
  if (problems.length) toast(problems.join(" "));
}

export async function attachFiles(botId: string, chosen: Chosen, mode: Mode = "files") {
  if (!isMainWindow) return toast("Quick Chat can't take files yet. Attach them in the main Skydocked window.");
  const { resets } = pending.get();
  const work = (adding.get(botId) ?? Promise.resolve()).then(() => addFiles(botId, chosen, resets, mode));
  adding.set(botId, work);
  await work;
  if (adding.get(botId) === work) adding.delete(botId);
}

export function selectOffice(botId: string, saved: OfficeFile, selected: number[]) {
  setPending(botId, pendingFor(botId).map((item) =>
    item === saved ? { ...saved, office: { ...saved.office, selected } } : item));
}

export function removeFile(botId: string, saved: PendingFile) {
  setPending(botId, pendingFor(botId).filter((other) => other !== saved));
  if (!("office" in saved)) deleteCopy(saved);
  focusComposer();
}

export async function sendWithFiles(botId: string, draft: string) {
  if (adding.has(botId)) return toast("A file is still being added. Send the message again in a moment.");
  if (!isReady(botId)) return;
  const files = pendingFor(botId);
  if (isInterviewing(botId)) {
    if (files.length && !draft.trim()) toast("Type an answer first. The files stay here until the questions are done.");
    return sendMessage(draft);
  }
  // Separate sends can return to the composer together after a failed provider lookup.
  if (files.length > MAX_FILES) return toast(`Remove files before sending. A message can have up to ${MAX_FILES} files.`);
  const replyTo = view.get().replyTargets[botId];
  const excerpts: string[] = [];
  const saved: SavedFile[] = [];
  try {
    for (const item of files) {
      if ("office" in item) excerpts.push(await checkedSelection(item.office));
      else saved.push(item);
    }
  } catch (error) {
    return toast(troubleOf(error));
  }
  if (pendingFor(botId) !== files || adding.has(botId) || !isReady(botId)) return;
  if (excerpts.length && (currentBot()?.id !== botId || (view.get().drafts[botId] ?? "") !== draft || isInterviewing(botId))) return;
  if (view.get().replyTargets[botId] !== replyTo) return toast("The reply changed while checking the file. Review the message and send again.");
  sendMessage(messageWith([draft, ...excerpts].filter(Boolean).join("\n\n"), saved), {
    isUnchanged: () => pendingFor(botId) === files,
    onSent: () => setPending(botId, []),
    restoreDraft: () => {
      // The user may have attached more files during the provider lookup.
      const newer = pendingFor(botId);
      if (files.length) setPending(botId, [...files, ...newer]);
      return draft;
    },
  });
}

export async function loadImage({ path, type }: SentFile): Promise<string | null> {
  if (!isNative) {
    const data = await findFile(path);
    return data === undefined ? null : dataUrl(type, data);
  }
  const { preview } = await shell.previewLibraryFile(path);
  return preview.kind === "image" ? dataUrl(type, preview.data) : null;
}

export function keepEndAboveFiles() {
  const el = scroller();
  const added = document.querySelector<HTMLElement>(".pending-files")?.offsetHeight;
  if (el && added && el.scrollHeight - el.scrollTop - el.clientHeight < added + NEAR_END) el.scrollTop = el.scrollHeight;
}

export const pickFiles = (mode: keyof typeof PICKER_ID) => document.getElementById(PICKER_ID[mode])?.click();

/** Office apps put a picture of the copied text next to the text. There the text is wanted. A browser calls a picture without a file "image.png". */
export function onPasteFiles(botId: string, event: ClipboardEvent) {
  const { types } = event.clipboardData;
  const files = [...event.clipboardData.files];
  const isPictureOfText = types.includes("text/plain") && types.includes("text/html") && files.every(({ name }) => name === "image.png");
  // WebKitGTK names the type of a copied file, but hides its address.
  if (isNative && types.includes("text/uri-list") && !event.clipboardData.getData("text/uri-list")) toast("Skydocked can't read copied files here. Drop them on the chat instead.");
  if (!files.length || isPictureOfText) return;
  event.preventDefault();
  void attachFiles(botId, files);
}

const fromShell = ({ name, size, data }: DroppedFile): ChosenFile => ({
  name,
  size,
  slice(start, end) {
    if (data === null) throw new Error(`${name} was not read`);
    return data.slice(start, end);
  },
});

/** Listens on the window, because a browser leaves the page for a file that is dropped where nothing takes it. */
export function useFileDrop(botId: string) {
  useEffect(() => {
    const listening = new AbortController();
    const chat = () => document.getElementById("chat");
    const mark = (isOver: boolean) => chat()?.toggleAttribute("data-dropping", isOver);
    const isInChat = (place: EventTarget | null) => place instanceof Node && chat()?.contains(place) === true;
    const add = (files: Chosen) => void attachFiles(botId, files).then(focusComposer);
    const take = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return null;
      event.preventDefault();
      return { transfer: event.dataTransfer, isOver: isInChat(event.target) };
    };
    const on = (name: "dragover" | "dragleave" | "drop", listener: (event: DragEvent) => void) => window.addEventListener(name, listener, { signal: listening.signal });
    on("dragover", (event) => {
      const drag = take(event);
      if (!drag) return;
      drag.transfer.dropEffect = drag.isOver ? "copy" : "none";
      mark(drag.isOver);
    });
    on("dragleave", (event) => {
      if (!event.relatedTarget) mark(false);
    });
    on("drop", (event) => {
      mark(false);
      const drag = take(event);
      if (drag?.isOver) add([...drag.transfer.files]);
    });
    const isAtChat = ({ x, y }: { readonly x: number; readonly y: number }) => isInChat(document.elementFromPoint(x, y));
    const stop = isNative && listenForFiles(isAtChat, mark, (files) => add(files.map((file) => file.then(fromShell))));
    return () => {
      mark(false);
      listening.abort();
      if (stop) stop();
    };
  }, [botId]);
}
