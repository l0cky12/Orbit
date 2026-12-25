import { Field } from "../dialogs/form";

export const Secret = ({ label, name, required = true }: { label: string; name: string; required?: boolean }) => (
  <Field label={label} name={name} type="password" autoComplete="new-password" minLength={8} required={required} />
);
