export type CommandId =
  | "palette" | "create" | "sidebar" | "settings" | "shortcuts" | "focus" | "find" | "unread" | "dictate" | "previous" | "next"
  | "details" | "apps";

export interface Shortcut {
  readonly label: string;
  readonly hint?: readonly [keys: readonly string[], text: string];
  readonly binds: readonly (readonly [keys: string, command?: CommandId])[];
  readonly joiner?: string;
}

export const shortcuts: readonly { readonly title: string; readonly rows: readonly Shortcut[] }[] = [
  { title: "Essentials", rows: [
    { label: "Search", binds: [["Ctrl K", "palette"], ["Ctrl Shift F", "palette"]], joiner: "or" },
    { label: "New Bot", binds: [["Ctrl N", "create"]] },
    { label: "Send", hint: [["Shift", "Enter"], "for new line"], binds: [["Enter"]] },
    { label: "Go to Bot", binds: [["Ctrl 1–9"]] },
    { label: "Toggle sidebar", binds: [["Ctrl B", "sidebar"], ["Cmd B", "sidebar"]], joiner: "or" },
    { label: "Settings", binds: [["Ctrl ,", "settings"]] },
    { label: "Keyboard shortcuts", binds: [["Ctrl /", "shortcuts"], ["?", "shortcuts"]], joiner: "or" },
  ] },
  { title: "Chat", rows: [
    { label: "Focus chat", binds: [["Ctrl I", "focus"]] },
    { label: "Find in chat", binds: [["Ctrl F", "find"]] },
    { label: "Mark as unread / read", binds: [["Ctrl Shift U", "unread"]] },
    { label: "Dictate", binds: [["Ctrl D", "dictate"]] },
  ] },
  { title: "Navigation", rows: [
    { label: "Previous / next Bot", binds: [["Alt ↑", "previous"], ["Alt ↓", "next"]], joiner: "/" },
    { label: "Next / previous area", binds: [["F6"], ["Shift F6"]], joiner: "/" },
    { label: "Move in a list", binds: [["↑"], ["↓"], ["←"], ["→"]] },
    { label: "First / last in a list", binds: [["Home"], ["End"]], joiner: "/" },
    { label: "Open the item", binds: [["Enter"]] },
  ] },
  { title: "Panels", rows: [
    { label: "Details", binds: [["Ctrl Alt B", "details"]] },
    { label: "Connect apps", binds: [["Ctrl Shift M", "apps"]] },
  ] },
];
