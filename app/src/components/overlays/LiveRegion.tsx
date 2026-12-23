import { useStore } from "../../lib/store";
import { overlays } from "../../ui/overlay-state";

/**
 * A screen reader hears nothing outside an open dialog, so each dialog has a region of its own.
 * Each text is a block, because a browser reports neighbouring inline texts as one.
 * A status is atomic by default, which has a screen reader read the older texts again with each new one.
 */
export function LiveRegion({ host }: { host: string }) {
  const { host: current, texts } = useStore(overlays, (state) => state.announcements);
  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="false">
      {current === host && texts.map(({ id, text }) => <p key={id}>{text}</p>)}
    </div>
  );
}
