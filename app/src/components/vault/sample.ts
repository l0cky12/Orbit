import type { Address, ImportRow, KeyPreset, VaultCategory, VaultClient, VaultEntry, VaultFields } from "../../core/vault";

const PRESETS: readonly KeyPreset[] = [
  { id: "anthropic", label: "Anthropic", keyName: "ANTHROPIC_API_KEY", keysPage: "https://platform.claude.com/settings/keys" },
  { id: "openai", label: "OpenAI", keyName: "OPENAI_API_KEY", keysPage: "https://platform.openai.com/api-keys" },
  { id: "xai", label: "xAI", keyName: "XAI_API_KEY", keysPage: "https://console.x.ai" },
  { id: "deepgram", label: "Deepgram", keyName: "DEEPGRAM_API_KEY", keysPage: "https://console.deepgram.com" },
  { id: "elevenlabs", label: "ElevenLabs", keyName: "ELEVENLABS_API_KEY", keysPage: "https://elevenlabs.io/app/settings/api-keys" },
  { id: "stripe", label: "Stripe", keyName: "STRIPE_SECRET_KEY", keysPage: "https://dashboard.stripe.com/apikeys" },
  { id: "fly", label: "Fly.io", keyName: "FLY_API_TOKEN", keysPage: "https://fly.io/tokens" },
  { id: "hetzner", label: "Hetzner", keyName: "HCLOUD_TOKEN", keysPage: "https://console.hetzner.cloud" },
  { id: "github", label: "GitHub", keyName: "GITHUB_TOKEN", keysPage: "https://github.com/settings/tokens" },
];

const HOME: Address = { street: "12 Orchard Lane", street2: "", city: "Portland", region: "OR", postalCode: "97205", country: "US" };
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const common = (id: string, title: string, lastUsed: VaultEntry["lastUsed"] = null) => ({ id, title, lastUsed, updatedAt: minutesAgo(3_000), isWeak: false });

const samples = (): readonly VaultEntry[] => [
  { ...common("key-1", "GITHUB_TOKEN", { by: "Pip", at: minutesAgo(2) }), category: "api_key", provider: "github" },
  { ...common("key-2", "WEATHER_KEY"), category: "api_key", provider: null },
  { ...common("login-1", "Corner Grocer", { by: "Fern", at: minutesAgo(190) }), category: "login", url: "https://grocer.example/login", username: "ana@example.com", hasTotp: true },
  { ...common("login-2", "City Library"), category: "login", url: "https://library.example", username: "ana", hasTotp: false },
  { ...common("contact-1", "Ana Example", { by: "Fern", at: minutesAgo(1_500) }), category: "contact", email: "ana@example.com", phone: "+1 555 0100", shipping: HOME, billing: HOME },
  { ...common("card-1", "Visa ending in 4242"), category: "card", last4: "4242", cardholder: "Ana Example", expiry: "08/29", billingZip: "97205" },
];

const ROWS: readonly ImportRow[] = [
  { index: 0, title: "Train Tickets", detail: "ana · trains.example", status: "new", note: "", isSuggested: true },
  { index: 1, title: "Corner Grocer", detail: "ana@example.com · grocer.example", status: "duplicate", note: "Already saved", isSuggested: false },
  { index: 2, title: "Old Forum", detail: "forum.example", status: "skipped", note: "No password", isSuggested: false },
];

const textOf = (fields: VaultFields, name: string) => (typeof fields[name] === "string" ? fields[name] : "");
const addressOf = (fields: VaultFields, name: string) => (typeof fields[name] === "object" ? fields[name] : null);

/** Takes from the form only what the page shows, so a secret goes nowhere. */
function shownOf(category: VaultCategory, id: string, fields: VaultFields): VaultEntry {
  const read = (name: string) => textOf(fields, name);
  switch (category) {
    case "api_key":
      return { ...common(id, read("name")), category, provider: read("provider") || null };
    case "login":
      return { ...common(id, read("title")), category, url: read("url"), username: read("username"), hasTotp: read("totp") !== "" };
    case "contact":
      return { ...common(id, read("fullName")), category, email: read("email"), phone: read("phone"), shipping: addressOf(fields, "shipping"), billing: addressOf(fields, "billing") };
    case "card": {
      const last4 = read("number").replace(/\D/g, "").slice(-4);
      return { ...common(id, `Card ending in ${last4}`), category, last4, cardholder: read("cardholder"), expiry: read("expiry"), billingZip: read("billingZip") };
    }
  }
}

function changed(entry: VaultEntry, change: VaultFields): VaultEntry {
  const { value: _, password: __, number, totp, name, title, fullName, ...rest } = change;
  const next = { ...entry, ...rest, title: textOf({ title: name ?? title ?? fullName ?? entry.title }, "title") } as VaultEntry;
  if (next.category === "login" && totp !== undefined) return { ...next, hasTotp: totp !== null };
  if (next.category === "card" && number !== undefined) return { ...next, last4: textOf(change, "number").replace(/\D/g, "").slice(-4) };
  return next;
}

/** Simulated like the rest of the browser build. It keeps no secret, tests no key and encrypts nothing. */
export function sampleVault(): VaultClient {
  let entries = samples();
  let locked = false;
  let serial = 0;
  let passphraseLength = 0;
  const put = (entry: VaultEntry) => void (entries = [...entries.filter(({ id }) => id !== entry.id), entry]);
  return {
    setLocked: async (next) => void (locked = next),
    overview: async () => locked ? { locked, entries: [], presets: [] } : ({ entries: [...entries].sort((a, b) => a.title.localeCompare(b.title)), presets: PRESETS }),
    async add(category, fields) {
      const entry = shownOf(category, `new-${++serial}`, fields);
      if (entries.some((each) => each.category === category && each.title === entry.title)) throw new Error(`${entry.title} is already in the Vault. Edit that entry instead.`);
      put(entry);
    },
    async update(id, change) {
      const entry = entries.find((each) => each.id === id);
      if (entry) put(changed(entry, change));
    },
    remove: async (id) => void (entries = entries.filter((entry) => entry.id !== id)),
    test: async () => ({ result: "works", message: "Simulated. No provider was asked." }),
    async code() {
      const seconds = Math.floor(Date.now() / 1_000);
      return { code: String((Math.floor(seconds / 30) * 7_919) % 1_000_000).padStart(6, "0"), secondsLeft: 30 - (seconds % 30), period: 30 };
    },
    previewImport: async () => ({ source: "chrome", rows: ROWS }),
    async importRows(_, rows) {
      if (rows.includes(0)) put({ ...common("import-0", "Train Tickets"), category: "login", url: "https://trains.example", username: "ana", hasTotp: false });
      return { added: rows.length, updated: 0, unchanged: 0 };
    },
    async backUp(passphrase) {
      passphraseLength = passphrase.length;
      return JSON.stringify({ format: "skydocked-vault", simulated: true });
    },
    async restore(_, passphrase) {
      if (passphrase.length !== passphraseLength) throw new Error("This passphrase does not open the backup. Nothing was changed.");
      return { added: 0, updated: 0, unchanged: entries.length };
    },
  };
}
