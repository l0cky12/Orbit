import { useStore } from "../../lib/store";
import { overlays } from "../../ui/overlay-state";

/**
 * A screen reader hears nothing outside an open dialog, so each dialog has a region of its own.
 * An announcement goes to one region only, because text in a covered region is announced when the dialog above it closes.
 * A status is atomic by default, which has a screen reader read the older text again with each new one.
 */
export function LiveRegion({ host }: { host: string }) {
  const announcements = useStore(overlays, (state) => state.announcements);
  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="false">
      {announcements.map((announcement) => announcement.host === host && <span key={announcement.id}>{announcement.text}</span>)}
    </div>
  );
}
