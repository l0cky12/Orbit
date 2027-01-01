import { useState, type FormEvent } from "react";
import { troubleOf } from "../../native/bridge";
import { providers } from "../../ui/models";
import { Field, textIn } from "./form";

/** Adds a program that speaks the Agent Client Protocol. It needs a name, because nobody has named it yet. */
export function AgentForm({ onAdded }: { onAdded: (provider: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => textIn(form, name).trim();
    const keyVariable = text("keyVariable");
    setBusy(true);
    setTrouble("");
    try {
      onAdded(await providers.addAgent({ name: text("name"), command: text("command"), args: text("args").split(/\s+/).filter(Boolean), ...(keyVariable && { keyVariable }) }));
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  return (
    <form className="setting-card agent-form" onSubmit={(event) => void onSubmit(event)}>
      <p>
        Add any coding agent that speaks the Agent Client Protocol (ACP). You can find agents in the{" "}
        <a href="https://agentclientprotocol.com/get-started/agents" target="_blank" rel="noreferrer noopener">ACP list</a>.
        It runs in a sandbox that can&apos;t see your files, but it can use the internet. Only add an agent you trust.
      </p>
      <Field label="Name" name="name" placeholder="My agent" maxLength={60} required pattern=".*\S.*" />
      <Field label="npm package with its version, or full path of a program" name="command" placeholder="my-agent@1.2.3" spellCheck={false} required />
      <Field label="Arguments, separated by spaces (optional)" name="args" placeholder="--acp" spellCheck={false} />
      <Field label="Environment variable for its API key (optional)" name="keyVariable" placeholder="MY_AGENT_API_KEY" spellCheck={false} />
      {trouble && <p className="provider-problem" role="alert">{trouble}</p>}
      <div className="account-actions"><button className="pill is-solid" disabled={busy}>{busy ? "Adding…" : "Add agent"}</button></div>
    </form>
  );
}
