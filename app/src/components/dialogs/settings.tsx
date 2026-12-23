import { openDialog } from "../../ui/overlay-state";

export type SettingsPage = "general" | "account" | "usage" | "bots" | "permissions" | "vault";

export const openSettings = (_page: SettingsPage = "general") => openDialog({ body: null });
