import type { LibraryItem } from "../types";

export interface LibraryFile {
  /** Relative to the workspace, with "/" between folders. */
  readonly path: string;
  readonly type: string;
  readonly size: number;
  readonly modifiedAt: string;
}

export interface LibraryFiles {
  readonly files: readonly LibraryFile[];
  /** True when the workspace holds more files than agentd lists. */
  readonly truncated: boolean;
}

export type Preview =
  | { readonly kind: "text"; readonly text: string; readonly truncated: boolean }
  | { readonly kind: "image"; readonly data: string }
  | { readonly kind: "none"; readonly reason: "too_large" | "not_supported" };

export interface FilePreview {
  readonly file: LibraryFile;
  readonly preview: Preview;
}

export interface LibraryService {
  listLibraryFiles(): Promise<LibraryFiles>;
  previewLibraryFile(path: string): Promise<FilePreview>;
  /** Copies the file to the Downloads folder and returns the path of the copy. */
  saveLibraryFile(path: string): Promise<string>;
  deleteLibraryFile(path: string): Promise<void>;
}

/** A file in the workspace. Its path tells it apart, because two folders can hold the same name. */
export interface WorkspaceItem extends LibraryItem {
  readonly path: string;
  readonly modifiedAt: string;
}
