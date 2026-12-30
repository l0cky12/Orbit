import { useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import type { VaultField, VaultForm } from "../../../core/cards/vault-form";
import type { ApprovalItem } from "../../../core/types";
import { troubleOf } from "../../../native/bridge";
import { core } from "../../../ui/session";
import { Icon } from "../../Icon";
import "./vault-form.css";

const OUTCOMES = {
  allowed: { icon: "shield", label: "Saved to Vault" },
  denied: { icon: "close", label: "Dismissed, nothing was saved" },
  stopped: { icon: "close", label: "Closed, nothing was saved" },
} as const;

const APP_OUTCOMES = {
  allowed: { icon: "shield", label: "Sent to Skydocked, not to the Bot" },
  denied: { icon: "close", label: "Cancelled" },
  stopped: { icon: "close", label: "Closed" },
} as const;

const INPUT_TYPES = { secret: "password", username: "text", email: "email", url: "url", text: "text" } as const;

/** The message menu replaces the browser's own menu, which people use to paste. */
const keepPasteMenu = (event: MouseEvent) => event.stopPropagation();

function Field({ field: { name, label, kind, optional }, disabled }: { field: VaultField; disabled: boolean }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = kind === "secret";
  return (
    <div className="vault-field">
      <label htmlFor={id}>
        {label}
        {optional && <small> (optional)</small>}
      </label>
      <span className="vault-input">
        <input
          id={id}
          name={name}
          type={shown ? "text" : INPUT_TYPES[kind]}
          autoComplete={secret ? "new-password" : "off"}
          autoCapitalize="none"
          spellCheck={false}
          required={!optional}
          disabled={disabled}
          onContextMenu={keepPasteMenu}
        />
        {secret && (
          <button type="button" className="link-button" data-action="vault-reveal" aria-label={`${shown ? "Hide" : "Show"} ${label}`} onClick={() => setShown(!shown)}>
            {shown ? "Hide" : "Show"}
          </button>
        )}
      </span>
    </div>
  );
}

type Values = Record<string, string> | null;

export function VaultFormCard({ botId, item, form, onAnswer }: { botId: string; item: Pick<ApprovalItem, "id" | "state">; form: VaultForm; onAnswer?(values: Values): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  const [trouble, setTrouble] = useState<string | null>(null);

  if (item.state !== "open" && item.state !== "processing") {
    const { icon, label } = (form.app ? APP_OUTCOMES : OUTCOMES)[item.state];
    return (
      <section className="card vault-done" data-state={item.state} aria-label={label}>
        <Icon name={icon} size={16} />
        <span>{label}</span>
        {form.app ? <span>{form.title}</span> : <code>{form.name}</code>}
      </section>
    );
  }

  /* A finished answer stays busy until the event from agentd closes the card. */
  const answer = (values: Values) => {
    if (answering.current) return;
    answering.current = true;
    setBusy(true);
    setTrouble(null);
    const pending = onAnswer ? onAnswer(values) : core.answerVaultForm({ botId, itemId: item.id, values });
    pending.catch((error: unknown) => {
      setTrouble(troubleOf(error));
      setBusy(false);
      answering.current = false;
    });
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    answer(Object.fromEntries(form.fields.map(({ name }) => [name, String(typed.get(name) ?? "")])));
  };

  const hasOpenFields = form.fields.some(({ kind }) => kind !== "secret");
  return (
    <section className="card vault-form" aria-label={form.title}>
      <h3 className="card-title">{form.title}</h3>
      {form.reason && <p className="card-subtitle">{form.reason}</p>}
      <form onSubmit={onSubmit} autoComplete="off">
        {form.fields.map((field) => <Field field={field} disabled={busy} key={field.name} />)}
        <p className="vault-note">
          <Icon name="shield" size={14} />
          {form.app ? <span>{form.app.note}</span> : <span>{form.replace ? "Replaces" : "Will be saved as"} <code>{form.name}</code> in the Vault on this computer. The Bot never sees {hasOpenFields ? "a masked field" : "the value"}.</span>}
        </p>
        {trouble && <p className="vault-trouble" role="alert">{trouble}</p>}
        <footer className="card-actions">
          <button type="button" className="pill is-quiet" data-action="vault-dismiss" disabled={busy} onClick={() => answer(null)}>Cancel</button>
          <button className="pill is-solid" data-action="vault-save" disabled={busy}>{busy ? "Working" : form.app?.button ?? "Save to Vault"}</button>
        </footer>
      </form>
    </section>
  );
}
