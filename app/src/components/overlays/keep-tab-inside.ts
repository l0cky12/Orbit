import type { KeyboardEvent } from "react";

/** Moves the focus between the first and the last stop. Returns whether it did. */
export function keepTabInside({ key, shiftKey, currentTarget }: KeyboardEvent<HTMLElement>) {
  if (key !== "Tab") return false;
  const stops = [...currentTarget.querySelectorAll<HTMLElement>('input, select:not(:disabled), button:not(:disabled, [tabindex="-1"])')];
  const [edge, other] = shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
  if (document.activeElement !== edge) return false;
  other?.focus();
  return true;
}
