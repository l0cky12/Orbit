import { useState, type FormEvent } from "react";
import { brands, type Brand, type BrandId } from "../../core/providers/catalog";
import type { ApiProvider, KeyStatus } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { copyText } from "../../ui/actions";
import { aimAt, providers } from "../../ui/models";
import { toast } from "../../ui/overlay-state";
import { textIn } from "./form";

interface KeySetup {
  readonly variable?: string;
  readonly inSecretsFile?: boolean;
  readonly command?: string;
  readonly hasDefaultModel?: boolean;
}

type KeyBrandId = Exclude<BrandId, "opencode" | "github-copilot" | "pi">;
export type KeyBrand = Brand & { readonly id: KeyBrandId };

const SETUPS: Readonly<Record<KeyBrandId, KeySetup>> = {
  openai: { variable: "OPENAI_API_KEY", inSecretsFile: true },
  anthropic: { variable: "ANTHROPIC_API_KEY", command: "ant auth login", hasDefaultModel: true },
  ollama: {},
  gemini: { variable: "GEMINI_API_KEY", inSecretsFile: true },
  openrouter: { variable: "OPENROUTER_API_KEY", inSecretsFile: true },
  xai: { variable: "XAI_API_KEY", inSecretsFile: true },
};

/** The ones that setup and an older agentd offer. Settings lists every provider. */
export const keyBrands = brands.filter((brand): brand is (typeof brands)[number] & KeyBrand => Object.hasOwn(SETUPS, brand.id));

export function SetupSteps({ brand: { id, name }, api }: { brand: KeyBrand; api: ApiProvider | undefined }) {
  const { variable, inSecretsFile, command, hasDefaultModel } = SETUPS[id];
  if (api && !variable) {
    return <p className="key-steps" id={`setup-${id}`}>Start {name} on the computer that runs agentd. It needs no key, and its models then show up in the model menu.</p>;
  }
  return (
    <div className="key-steps" id={`setup-${id}`}>
      <p>{!api && "Skydocked can't save keys yet. "}On the computer that runs agentd:</p>
      <ol>
        {variable ? (
          <li>
            Set <code>{variable}</code> in the environment of agentd
            {inSecretsFile && <>, or add it to <code>secrets.json</code> in the agentd home and give the file mode 600</>}
            {command && <>, or run <code>{command}</code></>}.
          </li>
        ) : (
          <li>Start {name}. It needs no key.</li>
        )}
        <li>Set <code>provider.kind</code> to <code>{id}</code> in <code>config.json</code>{!hasDefaultModel && <>, with a <code>model</code></>}.</li>
        <li>Restart agentd.</li>
      </ol>
      {variable && (
        <button className="link-button" onClick={() => void copyText(variable, `Copied ${variable}`)}>Copy variable name</button>
      )}
    </div>
  );
}

export function sourceOf({ configured, source, shadowedBy }: KeyStatus) {
  if (shadowedBy) return `${shadowedBy} in the environment of agentd wins over the key you saved. Remove the variable to use the saved key.`;
  if (source === "environment") return "The key comes from the environment of agentd. It wins over a key you save here.";
  if (source === "secrets.json") return "The key is in secrets.json on the computer that runs agentd, without encryption.";
  return configured ? "The key is saved and encrypted on the computer that runs agentd." : "No key is set.";
}

const keyTroubleOf = (error: unknown) => troubleOf(error).replace(/✖ (.+)\n\s*→ at value/g, "The key $1.");

interface KeyFormProps {
  brand: { readonly id: string; readonly name: string };
  status: KeyStatus;
  problem: string | null;
  /** What to expect while there is no key. */
  hint: string;
  onSave: (value: string) => Promise<void>;
  /** Missing when the key is removed as an account. */
  onDelete?: () => Promise<void>;
}

export function KeyForm({ brand: { id, name }, status, problem, hint, onSave, onDelete }: KeyFormProps) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const saved = (status.configured && status.source !== "environment") || status.shadowedBy !== null;
  const change = async (request: Promise<void>, done: string) => {
    setBusy(true);
    setTrouble(null);
    await request.then(
      () => toast(done),
      (error: unknown) => setTrouble(keyTroubleOf(error)),
    );
    setBusy(false);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = textIn(new FormData(event.currentTarget), "key").trim();
    event.currentTarget.reset();
    if (value) void change(onSave(value), `Saved the ${name} key`);
  };
  return (
    <div className="key-steps" id={`setup-${id}`}>
      <p>{sourceOf(status)}</p>
      {status.configured && problem && <p>{problem}</p>}
      <form className="login-code" onSubmit={onSubmit}>
        <input type="password" name="key" aria-label={`${name} API key`} placeholder={saved ? "Paste a new key" : "Paste the key"} autoComplete="off" spellCheck={false} required />
        <button className="pill is-solid" disabled={busy}>{saved ? "Replace key" : "Save key"}</button>
        {saved && onDelete && (
          <button type="button" className="pill is-quiet" disabled={busy} onClick={() => void change(onDelete(), `Deleted the ${name} key`)}>
            Delete key
          </button>
        )}
      </form>
      {trouble && <p className="key-trouble" role="alert">{trouble}</p>}
      {!status.configured && <p>{hint}</p>}
    </div>
  );
}

export const ModelKeyForm = ({ brand, status, problem }: { brand: KeyBrand; status: KeyStatus; problem: string | null }) => (
  <KeyForm
    brand={brand} status={status} problem={problem} hint={`The ${brand.name} models show up in the model menu once the key works.`}
    onSave={(value) => {
      aimAt(brand.id);
      return providers.saveKey(brand.id, value);
    }} onDelete={() => providers.deleteKey(brand.id)}
  />
);
