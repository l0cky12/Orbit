import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { closeDialog, openDialog } from "../../ui/overlay-state";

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

export const textIn = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

interface Question {
  title: string;
  text?: string;
  fields?: ReactNode;
  confirm: string;
  danger?: boolean;
  onSubmit: (form: FormData) => void;
}

function QuestionForm({ text, fields, confirm, danger, onSubmit }: Omit<Question, "title">) {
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

export const ask = ({ title, ...question }: Question) =>
  openDialog({ className: "dialog-small", title, body: <QuestionForm {...question} /> });
