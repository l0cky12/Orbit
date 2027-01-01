import { mode } from "../../ui/session";
import { useState, type ComponentType, type ReactNode } from "react";
import type { Address, CardEntry, ContactEntry, KeyEntry, KeyPreset, LoginEntry, VaultCategory, VaultEntry, VaultFields } from "../../core/vault";
import { openDialog, toast } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { Field } from "../dialogs/form";
import { change, vault } from "./state";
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
      <Field label="Variable" name="name" defaultValue={entry?.title ?? preset?.keyName} placeholder="SERVICE_API_KEY" pattern="[A-Za-z0-9_]+" title="Letters, digits and underscores" maxLength={100} spellCheck={false} required />
      <SecretField label={entry ? "New value" : "Value"} name="value" placeholder={entry ? KEEP : "Paste the key"} required={!entry} />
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

// Keep free text for saved addresses that use a country name instead of an ISO code.
const regions = new Intl.DisplayNames(["en"], { type: "region" });
const countries = "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" ")
  .map((code) => ({ code, name: regions.of(code) ?? code }))
  .sort((a, b) => a.name.localeCompare(b.name));

function AddressFields({ prefix, address }: { prefix: "shipping" | "billing"; address: Address | null | undefined }) {
  const field = (name: keyof Address, label: string) => (
    <Field label={label} name={`${prefix}.${name}`} defaultValue={address?.[name]} maxLength={name === "postalCode" ? 20 : 100} />
  );
  return (
    <fieldset className="vault-address" aria-label={prefix === "shipping" ? "Shipping address" : "Billing address"}>
      {prefix === "billing" && <legend>Billing address</legend>}
      {field("street", "Address")}
      {field("street2", "Address line 2")}
      {field("city", "City")}
      {field("region", "State or region")}
      <div className="vault-country">
        <Field label="Country" name={`${prefix}.country`} defaultValue={address?.country} list="vault-countries" maxLength={100} />
        <Icon name="chevronDown" size={14} />
      </div>
      {field("postalCode", "ZIP or postal code")}
    </fieldset>
  );
}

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
      <AddressFields prefix="shipping" address={entry?.shipping} />
      <Field label="Phone" name="phone" type="tel" defaultValue={entry?.phone} maxLength={50} />
      <Field label="Email" name="email" type="email" defaultValue={entry?.email} maxLength={320} />
      <datalist id="vault-countries">
        {countries.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
      </datalist>
      {mode.kind !== "home" && <p>Your Bots can read your contact info to fill in forms and bookings.</p>}
      <label className="vault-check">
        <input type="checkbox" checked={isSame} onChange={() => setSame(!isSame)} />
        Billing address is the same
      </label>
      {!isSame && <AddressFields prefix="billing" address={entry?.billing} />}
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
      <p>Skydocked doesn't store the security code.</p>
    </VaultForm>
  );
}

const open = (title: string, body: ReactNode, isTall = false) => openDialog({ className: `dialog-small dialog-vault vault-editor${isTall ? " is-tall" : ""}`, title, body });

export const openNewKey = (presets: readonly KeyPreset[], preset?: KeyPreset) => open(preset ? `Add a key for ${preset.label}` : "Add environment secret", <KeyForm preset={preset} presets={presets} />);

const NEW: Readonly<Record<Exclude<VaultCategory, "api_key">, { title: string; Form: ComponentType; isTall?: boolean }>> = {
  login: { title: "Add a login", Form: LoginForm },
  contact: { title: "Add contact info", Form: ContactForm, isTall: true },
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
      return open("Edit contact info", <ContactForm entry={entry} />, true);
    case "card":
      return open(title, <CardForm entry={entry} />);
  }
}
