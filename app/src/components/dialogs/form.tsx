import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { troubleOf } from "../../native/bridge";
import { closeDialog, openDialog, topDialog } from "../../ui/overlay-state";

interface FieldProps extends ComponentProps<"input"> {
  label: string;
}

export const Field = ({ label, ...input }: FieldProps) => (
  <label className="field">
    <span>{label}</span>
    <input autoComplete="off" {...input} />
  </label>
);

export const AreaField = ({ label, ...area }: ComponentProps<"textarea"> & { label: string }) => (
  <label className="field">
    <span>{label}</span>
    <textarea {...area} />
  </label>
);

interface FormButtonsProps {
  confirm: string;
  danger?: boolean | undefined;
  disabled?: boolean;
}

export const FormButtons = ({ confirm, danger, disabled }: FormButtonsProps) => (
  <footer className="dialog-actions">
    <button type="button" className="pill is-quiet" data-action="close-dialog" onClick={closeDialog}>
      Cancel
    </button>
    <button type="submit" className={danger ? "pill is-danger" : "pill is-solid"} disabled={disabled}>
      {confirm}
    </button>
  </footer>
);

interface SubmitFormProps {
  confirm: string;
  busyLabel: string;
  lockFields?: boolean;
  troubleClass: string;
  danger?: boolean | undefined;
  submit: (form: FormData) => Promise<void>;
  children: ReactNode;
}
/** Stays open with the reason when agentd refuses, so nothing has to be typed again. */
export function SubmitForm({ confirm, busyLabel, lockFields, submit, troubleClass, danger, children }: SubmitFormProps) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const send = async (form: FormData) => {
    const dialog = topDialog();
    setBusy(true);
    setTrouble("");
    try {
      await submit(form);
      dialog?.close();
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void send(new FormData(event.currentTarget));
      }}
    >
      {lockFields ? <fieldset disabled={busy} style={{ display: "contents" }}>{children}</fieldset> : children}
      {trouble && <p className={troubleClass} role="alert">{trouble}</p>}
      <FormButtons confirm={busy ? busyLabel : confirm} danger={danger} disabled={busy} />
    </form>
  );
}

export const textIn = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

interface Question {
  className?: string;
  title: string;
  text?: string;
  fields?: ReactNode;
  confirm: string;
  danger?: boolean;
  onSubmit: (form: FormData) => void;
  onClose?: () => void;
}

function QuestionForm({ text, fields, confirm, danger, onSubmit }: Omit<Question, "title" | "onClose">) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const first = form.current?.querySelector<HTMLElement>("input, textarea") ?? form.current?.querySelector<HTMLElement>("[type=submit]");
    first?.focus();
  }, []);
  return (
    <form ref={form} method="dialog" onSubmit={(event) => onSubmit(new FormData(event.currentTarget))}>
      {text && <p>{text}</p>}
      {fields}
      <FormButtons confirm={confirm} danger={danger} />
    </form>
  );
}

export const ask = ({ title, onClose, className = "dialog-small", ...question }: Question) =>
  openDialog({ className, title, body: <QuestionForm {...question} />, ...(onClose && { onClose }) });
