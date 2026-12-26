import { useState, type ComponentType, type ReactNode } from "react";
import type { Address, CardEntry, ContactEntry, KeyEntry, KeyPreset, LoginEntry, VaultCategory, VaultEntry, VaultFields } from "../../core/vault";
import { openDialog, toast } from "../../ui/overlay-state";
import { Field } from "../dialogs/form";
import { vault } from "./client";
import { change } from "./state";
import { SecretField, VaultForm, type Read } from "./vault-form";

const KEEP = "Leave empty to keep the saved one";

async function save(entry: VaultEntry | undefined, category: VaultCategory, name: string, fields: VaultFields) {
  await change(entry ? vault.update(entry.id, fields) : vault.add(category, fields));
  toast(`Saved ${name}`);
}

/** An empty secret means that the saved one stays, so it is left out of the change. */
const typed = (read: Read, name: string): VaultFields => (read(name) === "" ? {} : { [name]: read(name) });

function KeyForm({ entry, preset, presets }: { entry?: KeyEntry; preset?: KeyPreset | undefined; presets: readonly KeyPreset[] }) {
  const known = preset ?? presets.find(({ id }) => id === entry?.provider);
  const onSave = (read: Read) => {
    const name = read("name").trim();
    const provider = known?.id ?? presets.find(({ keyName }) => keyName === name)?.id ?? null;
    return save(entry, "api_key", name, { name, provider, ...typed(read, "value") });
  };
  return (
    <VaultForm confirm="Save key" onSave={onSave}>
      <Field label="Name" name="name" defaultValue={entry?.title ?? preset?.keyName} placeholder="SERVICE_API_KEY" pattern="[A-Za-z0-9_]+" title="Letters, digits and underscores" maxLength={100} spellCheck={false} required />
      <SecretField label={entry ? "New key" : "Key"} name="value" placeholder={entry ? KEEP : "Paste the key"} required={!entry} />
      {known && (
        <p>
          <a href={known.keysPage} target="_blank" rel="noreferrer noopener">Get a key from {known.label}</a>
        </p>
      )}
    </VaultForm>
  );
}

function LoginForm({ entry }: { entry?: LoginEntry }) {
  const [removesTotp, setRemovesTotp] = useState(false);
  const onSave = (read: Read) => {
    const title = read("title").trim();
    return save(entry, "login", title, { title, url: read("url"), username: read("username"), ...typed(read, "password"), ...typed(read, "totp"), ...(removesTotp && { totp: null }) });
  };
  return (
    <VaultForm confirm="Save login" onSave={onSave}>
      <Field label="Name" name="title" defaultValue={entry?.title} placeholder="GitHub" maxLength={200} required />
      <Field label="Website" name="url" defaultValue={entry?.url} placeholder="https://github.com/login" inputMode="url" maxLength={2_000} spellCheck={false} />
      <Field label="User name or email" name="username" defaultValue={entry?.username} maxLength={500} spellCheck={false} />
      <SecretField label="Password" name="password" placeholder={entry ? KEEP : ""} required={!entry} />
      <SecretField label="2FA key (optional)" name="totp" placeholder={entry?.hasTotp ? KEEP : "The setup key that the site shows under its QR code"} disabled={removesTotp} />
      {entry?.hasTotp && (
        <label className="vault-check">
          <input type="checkbox" checked={removesTotp} onChange={() => setRemovesTotp(!removesTotp)} />
          Remove the saved 2FA key
        </label>
      )}
    </VaultForm>
  );
}

const ADDRESS_FIELDS: readonly [name: keyof Address, label: string][] = [
  ["street", "Street"],
  ["street2", "Apartment or suite"],
  ["city", "City"],
  ["region", "State or region"],
  ["postalCode", "ZIP or postal code"],
  ["country", "Country"],
];

const AddressFields = ({ title, prefix, address }: { title: string; prefix: string; address: Address | null | undefined }) => (
  <fieldset className="vault-address">
    <legend>{title}</legend>
    {ADDRESS_FIELDS.map(([name, label]) => <Field key={name} label={label} name={`${prefix}.${name}`} defaultValue={address?.[name]} maxLength={name === "postalCode" ? 20 : 100} />)}
  </fieldset>
);

function readAddress(read: Read, prefix: string): Address | null {
  const value = (name: keyof Address) => read(`${prefix}.${name}`).trim();
  const address = { street: value("street"), street2: value("street2"), city: value("city"), region: value("region"), postalCode: value("postalCode"), country: value("country") };
  return Object.values(address).some(Boolean) ? address : null;
}

function ContactForm({ entry }: { entry?: ContactEntry }) {
  const [isSame, setSame] = useState(!entry || JSON.stringify(entry.shipping) === JSON.stringify(entry.billing));
  const onSave = (read: Read) => {
    const fullName = read("fullName").trim();
    const shipping = readAddress(read, "shipping");
    return save(entry, "contact", fullName, { fullName, email: read("email"), phone: read("phone"), shipping, billing: isSame ? shipping : readAddress(read, "billing") });
  };
  return (
    <VaultForm confirm="Save contact" onSave={onSave}>
      <Field label="Full name" name="fullName" defaultValue={entry?.title} maxLength={200} required />
      <Field label="Email" name="email" type="email" defaultValue={entry?.email} maxLength={320} />
      <Field label="Phone" name="phone" type="tel" defaultValue={entry?.phone} maxLength={50} />
      <AddressFields title="Shipping address" prefix="shipping" address={entry?.shipping} />
      <label className="vault-check">
        <input type="checkbox" checked={isSame} onChange={() => setSame(!isSame)} />
        Billing address is the same
      </label>
      {!isSame && <AddressFields title="Billing address" prefix="billing" address={entry?.billing} />}
    </VaultForm>
  );
}

function CardForm({ entry }: { entry?: CardEntry }) {
  const onSave = (read: Read) =>
    save(entry, "card", entry?.title ?? "the card", { cardholder: read("cardholder"), expiry: read("expiry"), billingZip: read("billingZip"), ...typed(read, "number") });
  return (
    <VaultForm confirm="Save card" onSave={onSave}>
      <Field label="Name on the card" name="cardholder" defaultValue={entry?.cardholder} maxLength={200} required />
      <SecretField label="Card number" name="number" inputMode="numeric" placeholder={entry ? KEEP : "1234 5678 9012 3456"} required={!entry} />
      <div className="vault-pair">
        <Field label="Expires" name="expiry" defaultValue={entry?.expiry} placeholder="08/29" pattern="\s*(0[1-9]|1[0-2])\/[0-9]{2}\s*" title="Month and year, such as 08/29" inputMode="numeric" required />
        <Field label="Billing ZIP" name="billingZip" defaultValue={entry?.billingZip} maxLength={20} />
      </div>
      <p>Orbit doesn't store the security code.</p>
    </VaultForm>
  );
}

const open = (title: string, body: ReactNode, isTall = false) => openDialog({ className: `dialog-small dialog-vault${isTall ? " is-tall" : ""}`, title, body });

export const openNewKey = (presets: readonly KeyPreset[], preset?: KeyPreset) => open(preset ? `Add a key for ${preset.label}` : "Add an API key", <KeyForm preset={preset} presets={presets} />);

const NEW: Readonly<Record<Exclude<VaultCategory, "api_key">, { title: string; Form: ComponentType; isTall?: boolean }>> = {
  login: { title: "Add a login", Form: LoginForm },
  contact: { title: "Add a contact", Form: ContactForm, isTall: true },
  card: { title: "Add a card", Form: CardForm },
};

export function openNew(category: VaultCategory, presets: readonly KeyPreset[]) {
  if (category === "api_key") return openNewKey(presets);
  const { title, Form, isTall } = NEW[category];
  open(title, <Form />, isTall);
}

export function openEdit(entry: VaultEntry, presets: readonly KeyPreset[]) {
  const title = `Edit ${entry.title}`;
  switch (entry.category) {
    case "api_key":
      return open(title, <KeyForm entry={entry} presets={presets} />);
    case "login":
      return open(title, <LoginForm entry={entry} />);
    case "contact":
      return open(title, <ContactForm entry={entry} />, true);
    case "card":
      return open(title, <CardForm entry={entry} />);
  }
}
