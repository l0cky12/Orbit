import { useStore } from "../../lib/store";
import { overlays } from "../../ui/overlay-state";

/** A screen reader hears nothing outside an open dialog, so each dialog has a region of its own. */
export function LiveRegion({ since }: { since: number }) {
  const { id, text } = useStore(overlays, (state) => state.announcement);
  return (
    <div className="visually-hidden" role="status" aria-live="polite">
      {id > since && <span key={id}>{text}</span>}
    </div>
  );
}
