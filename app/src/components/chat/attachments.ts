import { useEffect, type ClipboardEvent } from "react";
import { checkFile, dataUrl, MAX_FILES, messageWith, type CheckedFile, type SentFile } from "../../core/attachments/files";
import { findFile, keepFile } from "../../core/attachments/store";
import { createStore, useStore } from "../../lib/store";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { focusComposer, isReady, sendMessage } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { currentBot, view } from "../../ui/session";
import { scroller } from "./scrolling";

export const PICKER_ID = "attach-files";

const NONE: readonly CheckedFile[] = [];
const MAX_PROBLEMS = 3;
const NEAR_END = 40;

const pending = createStore<{ readonly files: Readonly<Record<string, readonly CheckedFile[]>>; readonly sending: boolean }>({ files: {}, sending: false });

const pendingFor = (botId: string) => pending.get().files[botId] ?? NONE;
const setPending = (botId: string, files: readonly CheckedFile[]) => pending.set({ files: { ...pending.get().files, [botId]: files } });

export const usePending = (botId: string) => useStore(pending, ({ files }) => files[botId] ?? NONE);
export const useIsSending = () => useStore(pending, ({ sending }) => sending);

export async function attachFiles(botId: string, chosen: readonly File[]) {
  const problems: string[] = [];
  for (const file of chosen) {
    const checked = await checkFile(file);
    if (!checked.ok) problems.push(checked.problem);
    else if (pendingFor(botId).length >= MAX_FILES) problems.push(`${file.name} was left out. A message can have up to ${MAX_FILES} files.`);
    else setPending(botId, [...pendingFor(botId), checked.file]);
  }
  const more = problems.length - MAX_PROBLEMS;
  if (more > 0) problems.splice(MAX_PROBLEMS, more, `${more} more ${more === 1 ? "file was" : "files were"} refused.`);
  if (problems.length) toast(problems.join(" "));
}

export function removeFile(botId: string, file: CheckedFile) {
  setPending(botId, pendingFor(botId).filter((other) => other !== file));
  focusComposer();
}

const save = (file: CheckedFile) => (isNative ? shell.saveAttachment(file.name, file.data) : keepFile(file));

export async function sendWithFiles(botId: string, draft: string) {
  const files = pendingFor(botId);
  if (!files.length) return sendMessage(draft);
  if (pending.get().sending || !isReady(botId)) return;
  pending.set({ sending: true });
  try {
    const saved = await Promise.all(files.map(async (file) => ({ path: await save(file), file })));
    if (currentBot()?.id !== botId || !isReady(botId)) return;
    sendMessage(messageWith(view.get().drafts[botId] ?? "", saved));
    setPending(botId, pendingFor(botId).filter((file) => !files.includes(file)));
  } catch (error) {
    toast(`The message was not sent, because its files could not be saved. ${troubleOf(error)}`);
  } finally {
    pending.set({ sending: false });
  }
}

/** The address to show an image from, or null when its file is gone. */
export async function loadImage({ path, type }: SentFile): Promise<string | null> {
  if (!isNative) {
    const data = await findFile(path);
    return data === undefined ? null : dataUrl(type, data);
  }
  const { preview } = await shell.previewLibraryFile(path);
  return preview.kind === "image" ? dataUrl(type, preview.data) : null;
}

/** Runs when the waiting files appear, so they do not cover the end of a conversation that was in view. */
export function keepEndAboveFiles() {
  const el = scroller();
  const added = document.querySelector<HTMLElement>(".pending-files")?.offsetHeight;
  if (el && added && el.scrollHeight - el.scrollTop - el.clientHeight < added + NEAR_END) el.scrollTop = el.scrollHeight;
}

export const pickFiles = () => document.getElementById(PICKER_ID)?.click();

/** Office apps put a picture of the copied text next to the text. There the text is wanted. */
export function onPasteFiles(botId: string, event: ClipboardEvent) {
  const { files, types } = event.clipboardData;
  if (!files.length || (types.includes("text/plain") && types.includes("text/html"))) return;
  event.preventDefault();
  void attachFiles(botId, [...files]);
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
