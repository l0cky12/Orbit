import { useLayoutEffect } from "react";

const counts = new Map<string, number>();

export function useBodyAttr(attr: string, active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const next = (counts.get(attr) ?? 0) + 1;
    counts.set(attr, next);
    if (next === 1) document.body.setAttribute(attr, "");
    return () => {
      const remaining = (counts.get(attr) ?? 1) - 1;
      if (remaining <= 0) {
        counts.delete(attr);
        document.body.removeAttribute(attr);
      } else {
        counts.set(attr, remaining);
      }
    };
  }, [attr, active]);
}
