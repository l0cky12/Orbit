import { flag, list, object, oneOf, text, type Parse } from "../../lib/parse";
import { oneLine } from "../text";
import type { ApprovalItem } from "../types";

const TOOL = "request_secret_form";
const KINDS = ["secret", "username", "email", "url", "text"] as const;

export interface VaultField {
  readonly name: string;
  readonly label: string;
  readonly kind: (typeof KINDS)[number];
  readonly optional: boolean;
}

/** What a Bot asks for. The answers never become part of it: they go from the card to agentd and nowhere else. */
export interface VaultForm {
  readonly name: string;
  readonly title: string;
  readonly reason: string;
  readonly fields: readonly VaultField[];
  readonly replace: boolean;
  /** Skydocked worded this form itself, and the answer goes to a setting instead of the Vault. */
  readonly app?: { readonly note: string; readonly button: string } | undefined;
}

const orElse = <T>(parse: Parse<T>, missing: T): Parse<T> => (input, path) => (input === undefined ? missing : parse(input, path));
const shown: Parse<string> = (input, path) => oneLine(text(input, path));

/** agentd gives the call as the model wrote it, so the defaults here are those of the tool: a field without a kind is a secret. */
export const vaultForm = object<VaultForm>(
  {
    name: shown, title: shown, reason: orElse(shown, ""), replace: orElse(flag, false),
    fields: list(object<VaultField>({ name: text, label: shown, kind: orElse(oneOf(KINDS), "secret"), optional: orElse(flag, false) }, {})),
  },
  { app: object<NonNullable<VaultForm["app"]>>({ note: shown, button: shown }, {}) },
);

interface AppField {
  readonly name: string;
  readonly label: string;
  readonly optional?: boolean;
}

const appForm = object<{ title: string; reason: string; note: string; button: string; fields: readonly AppField[] }>(
  { title: shown, reason: shown, note: shown, button: shown, fields: list(object<AppField>({ name: text, label: shown }, { optional: flag })) }, {},
);

/** The form that came with an approval, when agentd asks for a value itself. */
export function appFormFields(input: unknown): Pick<ApprovalItem, "title" | "icon" | "rule" | "vaultForm"> | null {
  try {
    const { title, reason, note, button, fields } = appForm(input);
    const secrets = fields.map((field): VaultField => ({ optional: false, ...field, kind: "secret" }));
    return { title, icon: "shield", rule: title, vaultForm: { name: title, title, reason, replace: false, fields: secrets, app: { note, button } } };
  } catch {
    return null;
  }
}

/** What an approval shows when a form answers it. Nothing for every other tool. */
export function vaultFormFields(tool: string, input: unknown): Pick<ApprovalItem, "title" | "icon" | "rule" | "vaultForm"> | null {
  if (tool !== TOOL) return null;
  try {
    const form = vaultForm(input);
    return { title: form.title, icon: "shield", rule: form.name, vaultForm: form };
  } catch {
    return null;
  }
}
