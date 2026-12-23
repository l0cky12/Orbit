export type CommandId =
  | "palette" | "create" | "compact" | "settings" | "shortcuts" | "focus" | "find" | "unread" | "dictate" | "previous" | "next"
  | "details" | "apps";

export interface Shortcut {
  readonly label: string;
  readonly hint?: readonly [keys: readonly string[], text: string];
  /** Keys as shown, separated by spaces. A bind without a command is handled by the field that has the focus. */
  readonly binds: readonly (readonly [keys: string, command?: CommandId])[];
  readonly joiner?: string;
}

/** The one list of shortcuts. The keyboard handler and the shortcuts dialog both read it. */
export const shortcuts: readonly { readonly title: string; readonly rows: readonly Shortcut[] }[] = [
  { title: "Essentials", rows: [
    { label: "Search", binds: [["Ctrl K", "palette"], ["Ctrl Shift F", "palette"]], joiner: "or" },
    { label: "New Bot", binds: [["Ctrl N", "create"]] },
    { label: "Send", hint: [["Shift", "Enter"], "for new line"], binds: [["Enter"]] },
    { label: "Go to Bot", binds: [["Ctrl 1–9"]] },
    { label: "Compact sidebar", binds: [["Ctrl B", "compact"]] },
    { label: "Settings", binds: [["Ctrl ,", "settings"]] },
    { label: "Keyboard shortcuts", binds: [["Ctrl /", "shortcuts"]] },
  ] },
  { title: "Chat", rows: [
    { label: "Focus chat", binds: [["Ctrl I", "focus"]] },
    { label: "Find in chat", binds: [["Ctrl F", "find"]] },
    { label: "Mark as unread / read", binds: [["Ctrl Shift U", "unread"]] },
    { label: "Dictate", binds: [["Ctrl D", "dictate"]] },
  ] },
  { title: "Navigation", rows: [{ label: "Previous / next Bot", binds: [["Alt ↑", "previous"], ["Alt ↓", "next"]], joiner: "/" }] },
  { title: "Panels", rows: [
    { label: "Details", binds: [["Ctrl Alt B", "details"]] },
    { label: "Connect apps", binds: [["Ctrl Shift M", "apps"]] },
  ] },
];
