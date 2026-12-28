import { oneOf } from "../lib/parse";
import { suggestions } from "./saved";
import { COLORS, SHAPES, type BotDraft } from "./types";
import eggbot from "./templates/dr-eggbot.json";

export const TEMPLATE_SITE = "https://orbital-bot-templates.vercel.app/";

const templates = [eggbot];

export function botTemplate(address: string, from?: string): BotDraft | undefined {
  const suffix = from ? `?from=${from}` : "";
  const template = templates.find(({ id, version }) => address === `orbit-bot://install/${id}/${version}${suffix}`);
  if (!template) return;
  const { id, name, about, instructions, shape, color } = template;
  return {
    templateId: id, name, about, instructions, shape: oneOf(SHAPES)(shape), color: oneOf(COLORS)(color),
    suggestions: suggestions(template.suggestions),
  };
}
