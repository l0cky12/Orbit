import type { Look, Routine } from "../../core/types";
import { openDialog } from "../../ui/overlay-state";

export function openCreateBot(_preset: Partial<Look> = {}) {
  openDialog({ title: "Create new Bot", body: null });
}
export function openEditAvatar(_botId: string) {
  openDialog({ body: null });
}
export function openManage(_botId: string) {
  openDialog({ body: null });
}
export function confirmDelete(_botId: string) {
  openDialog({ body: null });
}
export function confirmReset() {
  openDialog({ body: null });
}
export function askNewSection(_botId: string) {
  openDialog({ body: null });
}
/** Adds a routine, or edits the one it is given. */
export function askRoutine(_botId: string, _routine?: Routine) {
  openDialog({ body: null });
}
