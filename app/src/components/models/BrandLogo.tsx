import anthropic from "../../assets/providers/claude-color.svg?raw";
import gemini from "../../assets/providers/gemini-color.svg?raw";
import ollama from "../../assets/providers/ollama.svg?raw";
import openai from "../../assets/providers/openai.svg?raw";
import openrouter from "../../assets/providers/openrouter.svg?raw";
import xai from "../../assets/providers/xai.svg?raw";
import { brandOf, type BrandId } from "../../core/providers/catalog";
import { Icon } from "../Icon";

const LOGOS: Readonly<Record<BrandId, string>> = { openai, anthropic, ollama, gemini, openrouter, xai };

export function BrandLogo({ provider, badged = false }: { provider: string; badged?: boolean }) {
  const brand = brandOf(provider);
  return (
    <span className="brand-logo" data-brand={brand?.id} aria-hidden="true">
      {brand ? <i dangerouslySetInnerHTML={{ __html: LOGOS[brand.id] }} /> : <Icon name="bot" />}
      {badged && brand && <em>{brand.badge}</em>}
    </span>
  );
}
