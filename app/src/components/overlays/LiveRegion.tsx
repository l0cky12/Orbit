import { useStore } from "../../lib/store";
import { overlays } from "../../ui/overlay-state";

/**
 * A screen reader hears nothing outside an open dialog, so each dialog has a region of its own.
 * An announcement goes to one region only, because text in a covered region is announced when the dialog above it closes.
 */
export function LiveRegion({ host }: { host: string }) {
  const announcement = useStore(overlays, (state) => state.announcement);
  return (
    <div className="visually-hidden" role="status" aria-live="polite">
      {announcement?.host === host && <span key={announcement.id}>{announcement.text}</span>}
    </div>
  );
}
