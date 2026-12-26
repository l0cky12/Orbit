import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { FormButtons, textIn } from "../dialogs/form";
import { readable } from "./state";

export type Read = (name: string) => string;

interface VaultFormProps {
  readonly confirm: string;
  readonly busyText?: string;
  readonly disabled?: boolean;
  readonly children: ReactNode;
  /** The dialog closes when this ends, and stays open with the reason when it fails. */
  readonly onSave: (read: Read) => Promise<unknown>;
}

export function VaultForm({ confirm, busyText = "Saving", disabled = false, children, onSave }: VaultFormProps) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  useEffect(() => {
    const fields = [...(form.current?.querySelectorAll<HTMLElement & { value: string }>("input:not([type=file], [type=checkbox]), textarea") ?? [])];
    (fields.find(({ value }) => value === "") ?? fields[0])?.focus();
  }, []);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setTrouble(null);
    try {
      await onSave((name) => textIn(data, name));
      form.current?.closest("dialog")?.close();
    } catch (error) {
      setTrouble(readable(error));
      setBusy(false);
    }
  };
  return (
    <form ref={form} className="vault-form" onSubmit={(event) => void onSubmit(event)}>
      {children}
      {trouble && <p className="vault-trouble" role="alert">{trouble}</p>}
      <FormButtons confirm={busy ? busyText : confirm} disabled={busy || disabled} />
    </form>
  );
}

export function SecretField({ label, ...input }: ComponentProps<"input"> & { label: string }) {
  const id = useId();
  const [isShown, setShown] = useState(false);
  return (
    <div className="field vault-secret">
      <span><label htmlFor={id}>{label}</label></span>
      <input id={id} type={isShown ? "text" : "password"} autoComplete="new-password" spellCheck={false} {...input} />
      <button type="button" aria-label={`${isShown ? "Hide" : "Show"} ${label.toLowerCase()}`} onClick={() => setShown(!isShown)}>
        {isShown ? "Hide" : "Show"}
      </button>
    </div>
  );
}
