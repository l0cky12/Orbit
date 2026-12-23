import type { FileRef, Scene } from "../../core/types";
import { openDialog } from "../../ui/overlay-state";

/** What a file, a picture and a Library entry have in common. */
export type OpenableFile = Pick<FileRef, "name"> & { type?: string; size?: string; scene?: Scene };

export const openFile = (_file: OpenableFile) => openDialog({ body: null });
