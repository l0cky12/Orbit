import { paths, type IconName } from "../lib/icon-paths";

/** The same drawing as markup, for content that is built as an HTML string. */
export const iconMarkup = (name: IconName, size?: number) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"${size ? ` style="width:${size}px;height:${size}px"` : ""}>${paths[name]}</svg>`;

export function Icon({ name, size }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={size ? { width: size, height: size } : undefined}
      dangerouslySetInnerHTML={{ __html: paths[name] }}
    />
  );
}
