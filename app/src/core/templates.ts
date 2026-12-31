import { oneOf } from "../lib/parse";
import { suggestions } from "./saved";
import { ABOUT_LIMIT, BOT_NAME_LIMIT, COLORS, INSTRUCTIONS_LIMIT, SHAPES, type BotDraft } from "./types";
import templates from "./templates.json";

export const TEMPLATE_SITE = "https://www.skydocked.com/bots";

export function templateLink(address: string) {
  const match = /^(?:skydocked|orbit)-bot:\/\/install\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([1-9][0-9]*)(?:\?from=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}))?$/.exec(address);
  const [, id, value, code] = match ?? [];
  const version = Number(value);
  if (!id || id.length > 80 || !Number.isSafeInteger(version)) return;
  return { id, version, code };
}

type TemplateRef = { id: string; version: number };

export function bundledTemplate(ref: TemplateRef) {
  const record = templates.find(({ id, version }) => id === ref.id && version === ref.version);
  return record && readTemplate(ref, { schemaVersion: 1, ...record });
}

const fields = new Set(["schemaVersion", "id", "version", "name", "about", "instructions", "shape", "color", "suggestions", "examples", "capabilities", "source"]);

function validText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && !!value.trim() && !value.includes("\0");
}

export function readTemplate(ref: TemplateRef, input: unknown): BotDraft | undefined {
  if (!input || typeof input !== "object" || Object.keys(input).some((key) => !fields.has(key))) return;
  const { schemaVersion, id, version, name, about, instructions, shape, color, suggestions: prompts } = input as Record<string, unknown>;
  if (schemaVersion !== 1 || id !== ref.id || version !== ref.version) return;
  if (!validText(name, BOT_NAME_LIMIT) || !validText(about, ABOUT_LIMIT) || !validText(instructions, INSTRUCTIONS_LIMIT)) return;
  if (!Array.isArray(prompts) || !prompts.length || prompts.length > 12) return;
  try {
    const parsed = suggestions(prompts);
    if (!parsed.every(({ label }) => validText(label, 200))) return;
    return { templateId: ref.id, name, about, instructions, shape: oneOf(SHAPES)(shape), color: oneOf(COLORS)(color), suggestions: parsed };
  } catch {
    return undefined;
  }
}
