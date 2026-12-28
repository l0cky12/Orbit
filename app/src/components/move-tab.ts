import type { KeyboardEvent } from "react";

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

export function moveTab(event: KeyboardEvent<HTMLElement>) {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.findIndex((tab) => tab === event.target);
  const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : STEPS[event.key] ? tabs.at((at + (STEPS[event.key] ?? 0)) % tabs.length) : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}
