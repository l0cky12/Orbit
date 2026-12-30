import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { COLORS, SHAPES, type Bot, type Look } from "../../core/types";
import { Avatar, cssVars } from "../Avatar";
import { agentdCall } from "../../native/agentd-call";
import { decodeChunk, isNative, isSimulated, shell, troubleOf } from "../../native/bridge";
import { openDialog } from "../../ui/overlay-state";
import { core } from "../../ui/session";
import { FormButtons } from "./form";
import { shapes } from "../avatar-shapes";

export type Face = Pick<Look, "shape" | "color" | "photo">;

export function useDraftLook(first: Face) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ look: first, choices: 0 });
  const choose = (change: Partial<Face>) => setDraft(({ look, choices }) => ({ look: { ...look, ...change }, choices: choices + 1 }));
  return { ...draft, choose, busy, setBusy };
}

export function DraftFace({ id, look, choices }: { id: string; look: Face; choices: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (choices) ref.current?.querySelector(".avatar")?.classList.add("is-happy");
  }, [choices]);
  return (
    <div className="create-face" ref={ref}>
      <Avatar key={choices} bot={{ id, ...look }} size="84px" track />
    </div>
  );
}

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

function moveChoice(event: KeyboardEvent<HTMLElement>) {
  const step = STEPS[event.key];
  if (!step) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = radios.at((radios.findIndex((radio) => radio === event.target) + step) % radios.length);
  next?.focus();
  next?.click();
  event.preventDefault();
}

const Shapes = ({ look, onChoose }: { look: Face; onChoose: (change: Partial<Face>) => void }) => (
  <div className="shape-panel">
    <div className="shape-grid" role="radiogroup" aria-label="Shape" onKeyDown={moveChoice}>
      {SHAPES.map((shape) => (
        <button
          key={shape}
          type="button"
          role="radio"
          className="avatar-host"
          data-shape={shape}
          aria-checked={shape === look.shape}
          aria-label={shapes[shape].label}
          onClick={() => onChoose({ shape })}
        >
          <Avatar bot={{ id: `pick-${shape}`, shape, color: look.color }} size="36px" ring />
        </button>
      ))}
    </div>
    <div className="swatches" role="radiogroup" aria-label="Colour" onKeyDown={moveChoice}>
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          data-color={color}
          aria-checked={color === look.color}
          aria-label={color}
          style={cssVars({ "--tone": `var(--bot-${color})` })}
          onClick={() => onChoose({ color })}
        />
      ))}
    </div>
  </div>
);

async function thumbnail(file: Blob) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG or WebP up to 10 MB.");
  }
  const image = await createImageBitmap(file).catch(() => { throw new Error("This picture could not be opened."); });
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 256, 256);
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 256, 256);
  image.close();
  for (const quality of [0.86, 0.65, 0.45, 0.25, 0.1]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= 24000) return url;
  }
  throw new Error("Try a less detailed picture.");
}

async function generate(prompt: string) {
  if (isSimulated) throw new Error("Open the desktop app to generate a picture.");
  const { image } = isNative ? await shell.generateAvatar(prompt) : await agentdCall("/v1/home/avatar")<{ image: string }>("POST", "", { prompt });
  return decodeChunk(image, "image/jpeg");
}

export function LookPicker({ look, onChoose, busy, setBusy }: {
  look: Face; onChoose: (change: Partial<Face>) => void; busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [ai, setAi] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  async function select(source: Blob | Promise<Blob>) {
    setBusy(true);
    setError("");
    try {
      onChoose({ photo: await thumbnail(await source) });
    } catch (reason) {
      setError(troubleOf(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="picture-picker">
      <input hidden type="file" ref={input} accept="image/jpeg,image/png,image/webp" aria-label="Choose photo" onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) { setAi(false); void select(file); }
      }} />
      <div className="picture-options">
        <button type="button" className="pill is-quiet" disabled={busy} aria-pressed={!ai && !look.photo}
          onClick={() => { setAi(false); setError(""); if (look.photo) onChoose({ photo: "" }); }}>Shapes</button>
        <button type="button" className="pill is-quiet" disabled={busy}
          onClick={() => input.current?.click()}>Upload photo</button>
        <button type="button" className="pill is-quiet" disabled={busy} aria-expanded={ai}
          onClick={() => { setAi(!ai); setError(""); }}>Generate with AI</button>
      </div>
      {ai && (
        <div className="shape-panel picture-prompt">
          <label className="field">
            <span>Describe the picture</span>
            <textarea rows={2} maxLength={600} placeholder="A curious fox in a blue spacesuit" value={prompt}
              disabled={busy} onChange={(event) => setPrompt(event.target.value)} />
          </label>
          <p>OpenAI receives this description. API charges apply.</p>
          <button type="button" className="pill is-quiet" disabled={busy || !prompt.trim()}
            onClick={() => void select(generate(prompt.trim()))}>{busy ? "Generating…" : "Generate"}</button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!ai && !look.photo && <Shapes look={look} onChoose={onChoose} />}
    </div>
  );
}

function EditAvatar({ bot }: { bot: Bot }) {
  const { look, choices, choose, busy, setBusy } = useDraftLook({ shape: bot.shape, color: bot.color, ...(bot.photo && { photo: bot.photo }) });
  return (
    <form method="dialog" onSubmit={() => core.updateBot({ botId: bot.id, patch: look })}>
      <DraftFace id={bot.id} look={look} choices={choices} />
      <div className="field">
        <LookPicker look={look} onChoose={choose} busy={busy} setBusy={setBusy} />
      </div>
      <FormButtons confirm="Save" disabled={busy} />
    </form>
  );
}

export function openEditAvatar(botId: string) {
  const bot = core.snapshot().bots.find(({ id }) => id === botId);
  if (bot) openDialog({ className: "dialog-create is-avatar", title: `${bot.name}'s avatar`, body: <EditAvatar bot={bot} /> });
}
