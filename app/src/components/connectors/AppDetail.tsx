import type { ReactNode } from "react";
import { openDialog } from "../../ui/overlay-state";
import { Row } from "../dialogs/setting-rows";

interface AppInfo {
  label: string;
  note: string;
  lead: ReactNode;
  children: ReactNode;
}

export function AppRow({ label, note, lead, open, children }: AppInfo & { open: () => void }) {
  return (
    <div className="setting-row">
      <button className="app-summary" aria-label={`View ${label} details`} aria-haspopup="dialog" onClick={open}>
        {lead}
        <span><b>{label}</b><small>{note}</small></span>
      </button>
      {children}
    </div>
  );
}

export function AppDetail({ label, note, lead, action, children }: AppInfo & { action: ReactNode }) {
  return (
    <div className="app-detail scrolls">
      <Row label={label} note={note} lead={lead}>{action}</Row>
      {children}
    </div>
  );
}

export const openAppDetail = (label: string, body: ReactNode) =>
  openDialog({ label, className: "dialog-wide dialog-app-detail", body });
