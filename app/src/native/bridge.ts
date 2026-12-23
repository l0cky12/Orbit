import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Cli, Login, LoginMethod, Overview, Selection } from "../core/providers/types";
import type { AgentEvent } from "./events";

export const isNative = isTauri();

export const QUICK_LAYOUTS = ["palette", "panel", "card", "strip"] as const;
export type QuickLayout = (typeof QUICK_LAYOUTS)[number];

export type FollowUpdate =
  | { readonly kind: "opening"; readonly lastSeq: number }
  | { readonly kind: "events"; readonly events: readonly AgentEvent[] }
  | { readonly kind: "cleared" };

export interface BotLine {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly waiting: boolean;
}

export interface Desktop {
  readonly layout: QuickLayout;
  readonly tray: boolean;
  readonly shortcut: boolean;
  readonly bots: readonly BotLine[];
}

export interface Notice {
  readonly botId: string;
  readonly title: string;
  readonly body: string;
  readonly sound: boolean;
}

export type ShortcutState =
  | { readonly state: "off" | "asking" }
  | { readonly state: "bound"; readonly trigger: string }
  | { readonly state: "unavailable"; readonly reason: string };

export type AgentdState =
  | { readonly state: "connecting" }
  | { readonly state: "connected"; readonly url: string }
  | { readonly state: "unavailable"; readonly reason: string };

export interface DesktopStatus {
  readonly agentd: AgentdState;
  readonly shortcut: ShortcutState;
  readonly trayShown: boolean;
  readonly notifications: string | null;
  readonly hyprland: {
    readonly version: string | null;
    readonly scales: readonly number[];
    readonly shortcut: string | null;
    readonly example: string;
  } | null;
}

export const troubleOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);

export const shell = {
  loadDocuments: () => invoke<Record<string, string>>("load_documents"),
  saveDocument: (key: string, text: string) => invoke<void>("save_document", { key, text }),
  removeDocument: (key: string) => invoke<void>("remove_document", { key }),

  follow(botId: string, onUpdate: (update: FollowUpdate) => void) {
    const updates = new Channel<FollowUpdate>();
    updates.onmessage = onUpdate;
    return invoke<void>("follow", { botId, updates });
  },
  sendMessage: (message: { botId: string; botName: string; turnId: string; text: string; selection?: Selection }) =>
    invoke<void>("send_message", message),
  stopTurn: (turn: { botId: string; turnId: string }) => invoke<void>("stop_turn", turn),
  decide: (decision: { botId: string; callId: string; allow: boolean }) => invoke<void>("decide", decision),
  forgetBot: (botId: string) => invoke<void>("forget_bot", { botId }),
  resetConversations: () => invoke<void>("reset_conversations"),

  providerOverview: () => invoke<Overview>("provider_overview"),
  loginStatus: (provider: Cli) => invoke<Login | null>("login_status", { provider }),
  startLogin: (provider: Cli, method: LoginMethod) => invoke<Login | null>("start_login", { provider, method }),
  submitLoginCode: (provider: Cli, code: string) => invoke<Login | null>("submit_login_code", { provider, code }),
  cancelLogin: (provider: Cli) => invoke<Login | null>("cancel_login", { provider }),

  syncDesktop: (desktop: Desktop) => invoke<void>("sync_desktop", { desktop }),
  desktopStatus: () => invoke<DesktopStatus>("desktop_status"),
  notify: (notice: Notice) => invoke<void>("notify", { notice }),
  showQuickChat: (botId: string) => invoke<void>("show_quick_chat", { botId }),
  hideQuickChat: () => invoke<void>("hide_quick_chat"),
  lookingAt: (botId: string) => invoke<void>("looking_at", { botId }),
  openMain: (botId: string) => invoke<void>("open_main", { botId }),

  onDesktopChanged: (run: () => void) => listen("desktop-changed", run),
  onQuickChatOpened: (run: (botId: string | null) => void) => listen<string | null>("quick-chat-opened", ({ payload }) => run(payload)),
  onBotOpened: (run: (botId: string) => void) => listen<string>("bot-opened", ({ payload }) => run(payload)),
};
export type Shell = typeof shell;
