import { brandOf } from "../../core/providers/catalog";
import { useProviders } from "../../ui/models";
import { Icon } from "../Icon";

const FILES = import.meta.glob<string>("../../assets/providers/*.svg", { query: "?raw", import: "default", eager: true });
/** Each file has the name of its brand. */
const LOGOS: ReadonlyMap<string, string> = new Map(Object.entries(FILES).map(([path, svg]) => [path.replace(/^.*\/|\.svg$/g, ""), svg]));

export function BrandLogo({ provider }: { provider: string }) {
  const { overview } = useProviders();
  const brand = brandOf(provider, overview);
  const logo = LOGOS.get(brand?.id ?? provider);
  return (
    <span className="brand-logo" data-brand={brand?.id} aria-hidden="true">
      {logo ? <i dangerouslySetInnerHTML={{ __html: logo }} /> : brand && brand.id !== "openai-compatible" ? <b>{[...brand.name][0]?.toUpperCase()}</b> : <Icon name="bot" />}
    </span>
  );
}
