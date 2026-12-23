import { useState } from "react";
import { useStore } from "../../lib/store";
import { overlays } from "../../ui/overlay-state";

/** A screen reader hears nothing outside an open dialog, so each dialog has a region of its own. */
export function LiveRegion() {
  const { id, text } = useStore(overlays, (state) => state.announcement);
  const [old] = useState(id);
  return (
    <div className="visually-hidden" role="status" aria-live="polite">
      {id !== old && <span key={id}>{text}</span>}
    </div>
  );
}
