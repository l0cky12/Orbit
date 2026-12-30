import { VaultFormProblem } from './form.js';

/** A form that Skydocked words itself. A Bot only names what to connect, so it cannot make the user type a secret for something else. */
export type AppForm = {
  title: string;
  reason: string;
  note: string;
  button: string;
  fields: { name: string; label: string; optional?: true }[];
};

export type AppFormHandler = {
  form(input: unknown): AppForm | null;
  /** Rejects with a `VaultFormProblem` that names no value, and then the form stays open. */
  accept(input: unknown, values: ReadonlyMap<string, string>, call: { sessionId: string; callId: string }): Promise<void>;
};

const MAX_VALUE = 8_000;

export function valuesOf({ fields }: AppForm, given: Record<string, string>): Map<string, string> {
  const invalid = (message: string) => new VaultFormProblem('invalid', message);
  if (Object.keys(given).some((name) => !fields.some((field) => field.name === name))) throw invalid('The form has no such field.');
  return new Map(fields.flatMap(({ name, label, optional }) => {
    const value = (given[name] ?? '').trim();
    if (value === '' && optional) return [];
    if (value === '') throw invalid(`${label} is empty.`);
    if (/\p{Cc}/u.test(value) || value.length > MAX_VALUE) throw invalid(`${label} must be one line of at most ${MAX_VALUE} characters.`);
    return [[name, value] as const];
  }));
}
