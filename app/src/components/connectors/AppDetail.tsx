import { useLayoutEffect, useRef, type ReactNode } from "react";
import { menuOpen, openDialog } from "../../ui/overlay-state";
import { Fact, Row, Section } from "../dialogs/setting-rows";
import type { Preset } from "../../core/connectors/types";
import { appInformation, presetInformation } from "./app-information";

interface AppInfo {
  label: string;
  note: string;
  lead: ReactNode;
  children: ReactNode;
}

export function AppRow({ label, note, lead, open, children }: AppInfo & { open: () => void }) {
  return (
    <div className="setting-row">
      <button className="app-summary" aria-label={`View ${label} details`} onClick={open}>
        {lead}
        <span><b>{label}</b><small>{note}</small></span>
      </button>
      {children}
    </div>
  );
}

export function AppDetail({ appId, preset, label, note, lead, action, children }: AppInfo & { appId?: string | null; preset?: Preset | undefined; action: ReactNode }) {
  const info = appId ? appInformation.get(appId) : presetInformation(preset);
  return (
    <div className="app-detail scrolls">
      <Row label={label} note={note} lead={lead}>{action}</Row>
      {children}
      {info && (
        <Section title="Information">
          <Fact label="Developer" value={info.developer} />
          <Fact label="Category" value={info.category} />
          <Row label="Website">
            <a href={info.website} target="_blank" rel="noreferrer">{new URL(info.website).hostname}</a>
          </Row>
        </Section>
      )}
    </div>
  );
}

export const openAppDetail = (label: string, body: ReactNode) =>
  openDialog({ label, className: "dialog-wide dialog-app-detail", body });

export type OpenAppDetail = (label: string, body: ReactNode) => void;

export function AppDetailPage({ label, body, back, isForm }: { label: string; body: ReactNode; back: () => void; isForm?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const dialog = button.current?.closest("dialog");
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || menuOpen()) return;
      event.preventDefault();
      back();
    };
    // A confirmed uninstall can remove the button that held focus. Escape then
    // reaches the native dialog as a cancel event without a keydown inside it.
    const cancel = (event: Event) => {
      if (event.target !== dialog || event.defaultPrevented || menuOpen()) return;
      event.preventDefault();
      back();
    };
    button.current?.focus();
    dialog?.addEventListener("keydown", escape);
    dialog?.addEventListener("cancel", cancel);
    return () => {
      dialog?.removeEventListener("keydown", escape);
      dialog?.removeEventListener("cancel", cancel);
    };
  }, [back]);
  return (
    <section className={`apps-detail-page${isForm ? " is-form" : ""}`} aria-label={label}>
      <header>
        <button ref={button} aria-label="Back to apps" onClick={back}>
          <svg className="icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path d={isForm ? "m15 5-7 7 7 7" : "M20 12H4m7-7-7 7 7 7"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <h2>{label}</h2>
      </header>
      <div className="apps-detail-body scrolls">{body}</div>
    </section>
  );
}
