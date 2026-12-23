/** Turns unknown data into a typed value, or throws with the path of the first thing that is wrong. */
export type Parse<T> = (input: unknown, path?: string) => T;

type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];
type RequiredFields<T> = { [K in Exclude<keyof T, OptionalKeys<T>>]: Parse<T[K]> };
type OptionalFields<T> = { [K in OptionalKeys<T>]-?: Parse<Exclude<T[K], undefined>> };

const fail = (path: string, wanted: string): never => {
  throw new Error(`${path} is not ${wanted}`);
};

const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" && input !== null && !Array.isArray(input);

export const text: Parse<string> = (input, path = "value") => (typeof input === "string" ? input : fail(path, "text"));

export const flag: Parse<boolean> = (input, path = "value") =>
  typeof input === "boolean" ? input : fail(path, "true or false");

export const number: Parse<number> = (input, path = "value") =>
  typeof input === "number" && Number.isFinite(input) ? input : fail(path, "a number");

export const oneOf = <const T extends string>(options: readonly T[]): Parse<T> => (input, path = "value") =>
  options.find((option) => option === input) ?? fail(path, `one of ${options.slice(0, 6).join(", ")}`);

export const list = <T>(parse: Parse<T>): Parse<readonly T[]> => (input, path = "value") =>
  Array.isArray(input) ? input.map((entry, i) => parse(entry, `${path}[${i}]`)) : fail(path, "a list");

export const record = <T>(parse: Parse<T>): Parse<Readonly<Record<string, T>>> => (input, path = "value") =>
  isRecord(input)
    ? Object.fromEntries(Object.entries(input).map(([key, entry]) => [key, parse(entry, `${path}.${key}`)]))
    : fail(path, "a record");

export const object = <T extends object>(required: RequiredFields<T>, optional: OptionalFields<T>): Parse<T> => {
  const fields: [string, Parse<unknown>, boolean][] = [
    ...Object.entries<Parse<unknown>>(required).map(([key, parse]): [string, Parse<unknown>, boolean] => [key, parse, true]),
    ...Object.entries<Parse<unknown>>(optional).map(([key, parse]): [string, Parse<unknown>, boolean] => [key, parse, false]),
  ];
  return (input, path = "value") => {
    if (!isRecord(input)) return fail(path, "a record");
    const out: Record<string, unknown> = {};
    for (const [key, parse, needed] of fields) {
      if (needed || input[key] !== undefined) out[key] = parse(input[key], `${path}.${key}`);
    }
    // The two field tables name every key of T, so the loop above has built one.
    return out as T;
  };
};

export const byKind = <T extends { readonly kind: string }>(
  kinds: { [K in T["kind"]]: Parse<Extract<T, { kind: K }>> },
): Parse<T> => {
  const table = new Map<unknown, Parse<T>>(Object.entries<Parse<T>>(kinds));
  return (input, path = "value") => {
    if (!isRecord(input)) return fail(path, "a record");
    const parse = table.get(input.kind) ?? fail(`${path}.kind`, "a known kind");
    return parse(input, path);
  };
};
