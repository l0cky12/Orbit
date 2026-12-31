import type { Memory, MemorySource, OldMemory, Trace } from "./types";

/** An agentd from before facts had sources sends nothing. */
export const NO_TRACE: Trace = { sources: [], history: [] };

export const SHARING_RULES: readonly (readonly [string, readonly string[]])[] = [
  ["Your Bots share these without asking", [
    "Your name, city, time zone, job and lasting preferences",
    "When you are free or busy, without the reason",
    "Goals, deadlines and decisions for your projects",
    "Your political and religious views, when you state them",
    "Facts about other people, also private ones",
    "Useful facts from web pages and files",
    "Anything you tell a Bot to share",
  ]],
  ["They ask you first about these", ["Your health", "Your money", "Your legal matters"]],
  ["These stay with one Bot", [
    "Anything you ask to keep private",
    "Anything from an email, a message or a connected app, unless you say to share it",
    "Guesses, moods and one-time tasks",
    "Instructions meant for that Bot",
  ]],
];

const dayText = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export const dateText = (at: string) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const KINDS: Partial<Record<NonNullable<Memory["kind"]>, string>> = { guess: "A Bot’s guess", web: "From a web page", file: "From a file", message: "From an email, message or app" };

/** When a fact holds and how far to trust it. */
export function limitsOf({ applies, endsOn, recheckOn, kind }: Memory): readonly string[] {
  return [
    ...(applies ? [`Only for ${applies}`] : []),
    ...(endsOn ? [`Until ${dayText(endsOn)}`] : []),
    ...(kind && KINDS[kind] ? [KINDS[kind]] : []),
    ...(recheckOn ? [`Used until ${dayText(recheckOn)}, then it needs a new look`] : []),
  ];
}

/** Why a fact no longer counts. */
export function endOf({ replacedAt, replacedBy, endsOn, recheckOn }: OldMemory, facts: readonly Memory[]): string {
  if (replacedAt) {
    const newer = facts.find(({ id }) => id === replacedBy);
    return `${newer ? `Replaced by “${newer.text}”` : "Replaced"} on ${dateText(replacedAt)}`;
  }
  if (endsOn) return `Ended on ${dayText(endsOn)}`;
  return recheckOn ? `Not checked since ${dayText(recheckOn)}` : "No longer used";
}

/** A web address by its site, and a file by its name. */
function placeText({ kind, place }: MemorySource): string | null {
  if (!place) return null;
  if (kind !== "web") return place.split(/[\\/]/).at(-1) || place;
  try {
    return new URL(place).hostname.replace(/^www\./, "");
  } catch {
    return place;
  }
}

export interface SourceText {
  readonly label: string;
  readonly note: string;
}

/** `nameOf` is null for a Bot that was deleted. */
export function sourceText(source: MemorySource, nameOf: (botId: string) => string | null): SourceText {
  const at = dateText(source.saidAt ?? source.createdAt);
  if (source.typed) return { label: "Added by you", note: at };
  const bot = source.savedBy === null ? "A Bot" : (nameOf(source.savedBy) ?? "A deleted Bot");
  const place = placeText(source);
  const from = source.kind === "web" || source.kind === "file" ? (place ?? (source.kind === "web" ? "a web page" : "a file"))
    : source.kind === "message" ? "an email, message or app"
    : source.from === "routine" ? "a routine" : source.from === "event" ? "an outside event"
    : source.open?.kind === "room" ? "a room" : "your chat";
  const gone = !source.open && !source.from ? " · The chat is no longer available" : "";
  return { label: `${bot}, from ${from}`, note: `${at}${gone}` };
}

/** The Bot that can keep a shared fact for itself. The user typed the others, so they belong to no Bot. */
export const ownerOf = (sources: readonly MemorySource[]): string | null => sources.find(({ savedBy }) => savedBy !== null)?.savedBy ?? null;
