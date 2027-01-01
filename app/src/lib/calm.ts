/** The user wants less motion, or a picture is being taken. */
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches || "frozen" in document.documentElement.dataset;
