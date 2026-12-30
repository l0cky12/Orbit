import type { ComponentProps } from "react";
import { cx } from "../../lib/cx";

/** The copy of the text behind the field gives it its size, because the desktop web views lack `field-sizing`. */
export const GrowingArea = ({ value, className, ...area }: ComponentProps<"textarea"> & { value: string }) => (
  <span className={cx("bot-grow", className)} data-text={`${value || area.placeholder || ""} `}>
    <textarea rows={1} value={value} {...area} />
  </span>
);

export const GrowingInput = ({ value, className, ...input }: ComponentProps<"input"> & { value: string }) => (
  <span className={cx("bot-grow is-line", className)} data-text={value || " "}>
    <input size={1} autoComplete="off" spellCheck={false} value={value} {...input} />
  </span>
);
