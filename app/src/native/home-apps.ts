import { troubleOf } from "./bridge";

export const HOME_TOO_OLD = "This Home runs an older version of Skydocked. Update it to connect apps.";

/** Every Home now forwards what the Apps page asks for, so only an older one gives this answer. */
export function sayHomeIsTooOld(error: unknown): never {
  throw troubleOf(error) === "No such Home endpoint." ? new Error(HOME_TOO_OLD) : error;
}

type Client = Record<string, (...input: never[]) => Promise<unknown>>;

export const throughHome = <T extends object>(client: T): T =>
  Object.fromEntries(Object.entries(client as Client).map(([name, run]) => [name, (...input: never[]) => run(...input).catch(sayHomeIsTooOld)])) as T;
