import { useEffect, useRef } from "react";
import type { Mood } from "../../core/types";
import { Avatar } from "../Avatar";
import type { Face } from "../dialogs/look-picker";

const HAPPY_MS = 1500;
const SPARKS = 10;

/** The user's own Bot leads through setup and shows what is going on. `hops` and `cheers` count its reasons to be happy. */
export function Host({ look, mood, hops, cheers }: { look: Face; mood: Mood; hops: number; cheers: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const face = ref.current?.querySelector(".avatar");
    if (!face || hops + cheers === 0) return;
    face.classList.add("is-happy");
    const timer = setTimeout(() => face.classList.remove("is-happy"), HAPPY_MS);
    return () => clearTimeout(timer);
  }, [hops, cheers]);
  return (
    <div className="onboarding-host" ref={ref} aria-hidden="true">
      <Avatar key={hops + cheers} bot={{ id: "setup-host", ...look }} size="76px" state={mood} track />
      {cheers > 0 && <span className="onboarding-sparks" key={`sparks-${cheers}`}>{Array.from({ length: SPARKS }, (_, i) => <i key={i} />)}</span>}
    </div>
  );
}
