import { useEffect, type ClipboardEvent } from "react";
import { checkFile, dataUrl, MAX_FILES, messageWith, type CheckedFile, type SentFile } from "../../core/attachments/files";
import { adding, pending, type SavedFile } from "../../core/attachments/pending";
import { findFile, forgetFile, keepFile } from "../../core/attachments/store";
import { useStore } from "../../lib/store";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { focusComposer, isReady, sendMessage } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { scroller } from "./scrolling";

export const PICKER_ID = "attach-files";

const NONE: readonly SavedFile[] = [];
const MAX_PROBLEMS = 3;
const NEAR_END = 40;

const pendingFor = (botId: string) => pending.get().files[botId] ?? NONE;
const setPending = (botId: string, files: readonly SavedFile[]) => pending.set({ files: { ...pending.get().files, [botId]: files } });

export const usePending = (botId: string) => useStore(pending, ({ files }) => files[botId] ?? NONE);

const save = (file: CheckedFile) => (isNative ? shell.saveAttachment(file.name, file.data) : keepFile(file));

function deleteCopy({ path, file }: SavedFile) {
  const deleting: Promise<unknown> = isNative ? shell.deleteLibraryFile(path) : forgetFile(path);
  deleting.catch((error) => toast(`The copy of ${file.name} was not deleted. ${troubleOf(error)}`));
}

async function addFiles(botId: string, chosen: readonly File[], resets: number) {
  const isReset = () => pending.get().resets !== resets;
  const problems: string[] = [];
  for (const file of chosen) {
    const checked = await checkFile(file);
    if (isReset()) return;
    if (!checked.ok) problems.push(checked.problem);
    else if (pendingFor(botId).length >= MAX_FILES) problems.push(`${file.name} was left out. A message can have up to ${MAX_FILES} files.`);
    else {
      try {
        const saved = { path: await save(checked.file), file: checked.file };
        if (isReset()) return deleteCopy(saved);
        setPending(botId, [...pendingFor(botId), saved]);
      } catch (error) {
        problems.push(`${file.name} could not be saved. ${troubleOf(error)}`);
      }
    }
  }
  const more = problems.length - MAX_PROBLEMS;
  if (more > 0) problems.splice(MAX_PROBLEMS, more, `${more} more ${more === 1 ? "file was" : "files were"} refused.`);
  if (problems.length) toast(problems.join(" "));
}

export async function attachFiles(botId: string, chosen: readonly File[]) {
  const { resets } = pending.get();
  const work = (adding.get(botId) ?? Promise.resolve()).then(() => addFiles(botId, chosen, resets));
  adding.set(botId, work);
  await work;
  if (adding.get(botId) === work) adding.delete(botId);
}

export function removeFile(botId: string, saved: SavedFile) {
  setPending(botId, pendingFor(botId).filter((other) => other !== saved));
  deleteCopy(saved);
  focusComposer();
}

export function sendWithFiles(botId: string, draft: string) {
  if (adding.has(botId)) return toast("A file is still being added. Send the message again in a moment.");
  if (!isReady(botId)) return;
  sendMessage(messageWith(draft, pendingFor(botId)));
  setPending(botId, []);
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

export const pickFiles = () => document.getElementById(PICKER_ID)?.click();

/** Office apps put a picture of the copied text next to the text. There the text is wanted. A browser calls a picture without a file "image.png". */
export function onPasteFiles(botId: string, event: ClipboardEvent) {
  const { types } = event.clipboardData;
  const files = [...event.clipboardData.files];
  const isPictureOfText = types.includes("text/plain") && types.includes("text/html") && files.every(({ name }) => name === "image.png");
  if (!files.length || isPictureOfText) return;
  event.preventDefault();
  void attachFiles(botId, files);
}

/** Listens on the window, because a browser leaves the page for a file that is dropped where nothing takes it. */
export function useFileDrop(botId: string) {
  useEffect(() => {
    const listening = new AbortController();
    const chat = () => document.getElementById("chat");
    const mark = (isOver: boolean) => chat()?.toggleAttribute("data-dropping", isOver);
    const take = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return null;
      event.preventDefault();
      return { transfer: event.dataTransfer, isOver: event.target instanceof Node && chat()?.contains(event.target) === true };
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
      if (drag?.isOver) void attachFiles(botId, [...drag.transfer.files]).then(focusComposer);
    });
    return () => {
      mark(false);
      listening.abort();
    };
  }, [botId]);
}
