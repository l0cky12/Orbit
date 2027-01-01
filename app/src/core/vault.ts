export type VaultCategory = "api_key" | "login" | "contact" | "card";

interface Common {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly lastUsed: { readonly by: string; readonly at: string } | null;
  /** The secret is too short or too common for agentd to take it out of a chat. */
  readonly isWeak: boolean;
}

export interface Address {
  readonly street: string;
  readonly street2: string;
  readonly city: string;
  readonly region: string;
  readonly postalCode: string;
  readonly country: string;
}

export type KeyEntry = Common & { readonly category: "api_key"; readonly provider: string | null };
export type LoginEntry = Common & { readonly category: "login"; readonly url: string; readonly username: string; readonly hasTotp: boolean };
export type ContactEntry = Common & {
  readonly category: "contact";
  readonly email: string;
  readonly phone: string;
  readonly shipping: Address | null;
  readonly billing: Address | null;
};
export type CardEntry = Common & { readonly category: "card"; readonly last4: string; readonly cardholder: string; readonly expiry: string; readonly billingZip: string };

/** An entry without its secrets. agentd never sends those. */
export type VaultEntry = KeyEntry | LoginEntry | ContactEntry | CardEntry;

export interface KeyPreset {
  readonly id: string;
  readonly label: string;
  readonly keyName: string;
  readonly keysPage: string;
}
export interface VaultOverview {
  readonly locked?: boolean;
  readonly entries: readonly VaultEntry[];
  readonly presets: readonly KeyPreset[];
}
export interface KeyTest {
  readonly result: "works" | "refused" | "unknown";
  readonly message: string;
}
export interface LoginCode {
  readonly code: string;
  readonly secondsLeft: number;
  readonly period: number;
}
export interface ImportRow {
  readonly index: number;
  readonly title: string;
  readonly detail: string;
  readonly status: "new" | "changed" | "duplicate" | "skipped";
  readonly note: string;
  readonly isSuggested: boolean;
}
export interface ImportPreview {
  readonly source: "env" | "1password" | "bitwarden" | "chrome";
  readonly rows: readonly ImportRow[];
}
export interface Saved {
  readonly added: number;
  readonly updated: number;
  readonly unchanged: number;
}

export type VaultFields = Readonly<Record<string, string | Address | null>>;

export interface VaultClient {
  overview(): Promise<VaultOverview>;
  setLocked(locked: boolean): Promise<void>;
  add(category: VaultCategory, fields: VaultFields): Promise<void>;
  update(id: string, change: VaultFields): Promise<void>;
  remove(id: string): Promise<void>;
  test(id: string): Promise<KeyTest>;
  code(id: string): Promise<LoginCode>;
  previewImport(text: string): Promise<ImportPreview>;
  /** `replace` has the chosen rows that the preview showed as a change, so nothing saved later is written over. */
  importRows(text: string, rows: readonly number[], replace: readonly number[]): Promise<Saved>;
  /** Gives the text of the encrypted file. */
  backUp(passphrase: string): Promise<string>;
  restore(bundle: string, passphrase: string): Promise<Saved>;
}

export interface VaultImport {
  readonly id: number;
  readonly preview: ImportPreview;
  readonly suggested: ReadonlySet<number>;
  save(picked: ReadonlySet<number>): Promise<Saved>;
}

const MAX_IMPORT_MB = 8;

/** A newer choice supersedes both the file read and the server preview. */
export function importReader(client: VaultClient, show: (read: VaultImport) => void, fail: (error: unknown) => void) {
  let latest = 0;
  return async (source: File | string) => {
    const id = ++latest;
    try {
      if (typeof source !== "string" && source.size > MAX_IMPORT_MB * 1_000_000) {
        throw new Error(`${source.name} is too large. The most is ${MAX_IMPORT_MB} MB.`);
      }
      const text = typeof source === "string" ? source : await source.text();
      if (id !== latest) return;
      const preview = await client.previewImport(text);
      if (id !== latest) return;
      const { rows } = preview;
      show({
        id, preview,
        suggested: new Set(rows.filter(({ isSuggested }) => isSuggested).map(({ index }) => index)),
        save(picked) {
          const replace = rows.filter(({ index, status }) => status === "changed" && picked.has(index)).map(({ index }) => index);
          return client.importRows(text, [...picked], replace);
        },
      });
    } catch (error) {
      if (id === latest) fail(error);
    }
  };
}

const STEPS = [
  { seconds: 86_400, unit: "d" },
  { seconds: 3_600, unit: "h" },
  { seconds: 60, unit: "m" },
] as const;
const MONTH_SECONDS = 30 * 86_400;

export function agoOf(at: string, now = Date.now()): string {
  const seconds = Math.max(0, (now - Date.parse(at)) / 1_000);
  if (seconds >= MONTH_SECONDS) return `on ${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
  const step = STEPS.find((each) => seconds >= each.seconds);
  return step ? `${Math.floor(seconds / step.seconds)}${step.unit} ago` : "just now";
}

export const usageOf = ({ lastUsed }: Pick<VaultEntry, "lastUsed">, now?: number) => (lastUsed ? `Last used by ${lastUsed.by} · ${agoOf(lastUsed.at, now)}` : "Not used yet");

export const hostOf = (url: string) => {
  const text = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
  return URL.canParse(text) ? new URL(text).hostname.replace(/^www\./, "") : url;
};

export const addressLine = ({ street, street2, city, region, postalCode, country }: Address) =>
  [street, street2, city, [region, postalCode].filter(Boolean).join(" "), country].filter(Boolean).join(", ");

export function detailOf(entry: VaultEntry): string {
  switch (entry.category) {
    case "api_key":
      return "";
    case "login":
      return [entry.username, hostOf(entry.url)].filter(Boolean).join(" · ");
    case "contact":
      return [entry.email, entry.phone, ...[entry.shipping ?? entry.billing].flatMap((address) => (address ? [addressLine(address)] : []))].filter(Boolean).join(" · ");
    case "card":
      return [entry.cardholder, `Expires ${entry.expiry}`, entry.billingZip && `ZIP ${entry.billingZip}`].filter(Boolean).join(" · ");
  }
}

export function matches(entry: VaultEntry, query: string): boolean {
  const addresses = entry.category === "contact" ? [entry.shipping, entry.billing].flatMap((address) => (address ? [addressLine(address)] : [])) : [];
  const text = [entry.title, detailOf(entry), ...addresses].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

const FIELD_NAMES: Readonly<Record<string, string>> = {
  value: "key",
  totp: "2FA key",
  fullName: "full name",
  number: "card number",
  billingZip: "billing ZIP",
  url: "website",
  username: "user name",
  postalCode: "postal code",
  street2: "second address line",
};

/** agentd names the field of each wrong value on a line of its own. */
export const explain = (trouble: string) =>
  trouble
    .replace(/✖ (.+?)\n\s*→ at ([\w.]+)/g, (_, problem: string, path: string) => {
      const field = path.split(".").at(-1) ?? path;
      return `The ${FIELD_NAMES[field] ?? field} ${problem}.`;
    })
    .replaceAll("\n", " ");

export function savedText({ added, updated, unchanged }: Saved): string {
  const parts = [added > 0 && `${added} added`, updated > 0 && `${updated} updated`, unchanged > 0 && `${unchanged} already saved`].filter(Boolean);
  return parts.join(", ") || "Nothing to save";
}
