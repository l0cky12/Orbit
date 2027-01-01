import { calm } from "../../lib/calm";

/** Where the notch of the last selected row was, for as long as React changes the page. */
let left: number | undefined;

function glide(notch: HTMLDivElement | null) {
  if (!notch) return;
  const from = left;
  left = undefined;
  if (from !== undefined && !calm()) {
    const by = from - notch.getBoundingClientRect().top;
    if (by) notch.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  }
  return () => {
    left = notch.getBoundingClientRect().top;
    queueMicrotask(() => { left = undefined; });
  };
}

/**
 * The opening from the selected row into the chat. It is part of its row, so it stays there while the list scrolls,
 * folds or gets another width. Three pieces, because only the middle one may stretch.
 */
export const Notch = () => (
  <div className="notch" ref={glide} aria-hidden="true">
    <svg className="notch-cap" viewBox="0 0 30 76">
      <path d="M30 14H24A24 24 0 0 0 24 62H30Z" />
      <path className="notch-line" d="M30 14H24A24 24 0 0 0 24 62H30" />
    </svg>
    <svg className="notch-deck" viewBox="0 0 10 76" preserveAspectRatio="none">
      <path d="M0 14H10V62H0Z" />
      <path className="notch-line" d="M0 14H10M0 62H10" />
    </svg>
    <svg className="notch-mouth" viewBox="0 0 24 76">
      <path d="M24 0H22.25A14 14 0 0 1 8.25 14H0V62H8.25A14 14 0 0 1 22.25 76H24Z" />
      <path className="notch-line" d="M22.25 0A14 14 0 0 1 8.25 14H0M0 62H8.25A14 14 0 0 1 22.25 76" />
    </svg>
  </div>
);
