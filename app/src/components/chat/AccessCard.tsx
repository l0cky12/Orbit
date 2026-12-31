import { useState, type FormEvent } from "react";
import { accountsOf, brandOf, isConnected } from "../../core/providers/catalog";
import type { NoteItem } from "../../core/types";
import type { AccessNeeded, CliStatus, Overview, ProviderAccount } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { canSendAgain, sendAgain } from "../../ui/actions";
import { providers, useChoice } from "../../ui/models";
import { itemsOf } from "../../ui/session";
import { textIn } from "../dialogs/form";
import { LoginState } from "../dialogs/provider-cli";
import { useLiveProviders } from "../dialogs/providers";
import { BrandLogo } from "../models/BrandLogo";
import { manageProviders } from "../models/ModelPicker";
import { openChatPicker } from "../models/PickerTrigger";
import { askedIn } from "./resend";

const nameOf = (provider: string, overview: Overview | null) =>
  overview?.cli.find((cli) => cli.provider === provider)?.name ?? brandOf(provider)?.name ?? "your model server";

/** What the card says before the user has fixed anything. */
function wordsOf({ trouble, account }: AccessNeeded, name: string, isCli: boolean, hasAccounts: boolean): readonly [title: string, text: string] {
  const missed = "so your message wasn't answered.";
  if (trouble === "sign_in") return [`Sign in to ${name} again`, `The sign-in${account ? ` for “${account.label}”` : ""} stopped working, ${missed}`];
  if (trouble === "api_key") return [`${name} needs a new API key`, `It didn't accept the key${account ? ` for “${account.label}”` : ""}, ${missed}`];
  if (hasAccounts) return ["Choose another account", `The ${name} account of this Bot was removed, ${missed}`];
  return [isCli ? `Sign in to ${name}` : `Add an API key for ${name}`, `There is no ${name} account, ${missed}`];
}

function KeyField({ name, onSave }: { name: string; onSave: (value: string) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = textIn(new FormData(event.currentTarget), "key").trim();
    event.currentTarget.reset();
    if (!value) return;
    setBusy(true);
    setTrouble("");
    try {
      await onSave(value);
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  return (
    <>
      <form className="access-key" onSubmit={(event) => void onSubmit(event)}>
        <input type="password" name="key" aria-label={`${name} API key`} placeholder="Paste API key" autoComplete="off" spellCheck={false} required />
        <button className="pill is-solid" disabled={busy}>{busy ? "Saving…" : "Save key"}</button>
      </form>
      {trouble && <p className="provider-problem" role="alert">{trouble}</p>}
    </>
  );
}

function SignIn({ cli, account }: { cli: CliStatus; account: ProviderAccount }) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const isPrimary = account.id === "primary";
  const login = isPrimary ? cli.login : account.login;
  const [method] = cli.methods;
  const run = async (request: Promise<unknown>) => {
    setBusy(true);
    setTrouble("");
    await request.catch((error: unknown) => setTrouble(troubleOf(error)));
    setBusy(false);
  };
  const { provider } = cli;
  const isPending = login?.state === "pending";
  return (
    <>
      {isPending
        ? <button className="pill is-quiet" disabled={busy} onClick={() => void run(isPrimary ? providers.cancel(provider) : providers.account(provider, { action: "cancel", id: account.id }))}>Cancel</button>
        : method && <button className="pill is-solid" disabled={busy} onClick={() => void run(isPrimary ? providers.start(provider, method) : providers.account(provider, { action: "login", id: account.id, method }))}>Sign in again</button>}
      {login && (isPending || login.state !== "completed") && <div className="access-login"><LoginState cli={{ ...cli, login, signedIn: false, ...(!isPrimary && { account: account.id }) }} /></div>}
      {trouble && <p className="provider-problem" role="alert">{trouble}</p>}
    </>
  );
}

/** The key of these turns was replaced. A chat that opens again must not ask for it twice. */
const savedFor = new Set<string | null>();

/** Takes the place of the failure line of a turn that only the user can get going again. */
export function AccessCard({ failure: { access, turnId, at }, botId }: { failure: NonNullable<NoteItem["failure"]>; botId: string }) {
  const { overview } = useLiveProviders();
  const choice = useChoice();
  const [saved, setSaved] = useState(savedFor.has(turnId));
  const { trouble, provider } = access;
  const cli = overview?.cli.find((each) => each.provider === provider);
  const name = nameOf(provider, overview);
  const mine = overview ? accountsOf(overview, provider) : [];
  const account = mine.find(({ id }) => id === access.account?.id);
  const login = account?.id === "primary" ? cli?.login : account?.login;

  const next = choice?.provider ?? overview?.configured.provider;
  const isPinnedToNothing = Boolean(overview?.accounts && choice?.account && next && !accountsOf(overview, next).some(({ id }) => id === choice.account));
  const canUseNext = Boolean(overview && next && isConnected(overview, next) && !isPinnedToNothing);
  const nextAccount = overview && next ? choice?.account || accountsOf(overview, next).find(({ isDefault }) => isDefault)?.id : undefined;
  const hasSwitched = canUseNext && (next !== provider || (access.account !== undefined && nextAccount !== access.account.id));
  const isMended = login?.state === "completed" && Date.parse(login.startedAt) > at;
  const isDone = hasSwitched || isMended || saved || (trouble === "no_account" && canUseNext);
  const text = turnId === null ? null : askedIn(itemsOf(botId), turnId);

  if (isDone) {
    return (
      <section className="card access" aria-label="Ready to send again" role="status">
        <Heading provider={next ?? provider} title={hasSwitched ? "Model changed" : saved ? "Key saved" : "Signed in"} text={text === null ? "Send your message again to go on." : "Your message is still here."} />
        {text !== null && <div className="card-actions"><button className="pill is-solid" onClick={() => canSendAgain(botId) && sendAgain(botId, text)}>Send again</button></div>}
      </section>
    );
  }

  const [title, reason] = wordsOf(access, name, Boolean(cli), mine.length > 0);
  const isFixable = trouble !== "no_account" && account !== undefined;
  const isFromEnvironment = account?.key?.source === "environment";
  const hasOther = overview?.connected?.some((each) => each !== provider) || mine.some(({ id }) => id !== access.account?.id);
  return (
    <section className="card access" aria-label={title} role="alert">
      <Heading provider={provider} title={title} text={reason} />
      {isFixable && isFromEnvironment && <p>The key comes from {account.key?.name} in the environment of agentd. Change it there, or add another account.</p>}
      {isFixable && !cli && !isFromEnvironment && (
        <KeyField name={name} onSave={async (value) => {
          await (account.id === "primary" ? providers.saveKey(provider, value) : providers.account(provider, { action: "replace", id: account.id, value }));
          savedFor.add(turnId);
          setSaved(true);
        }} />
      )}
      <div className="card-actions">
        {hasOther && <button className="pill is-quiet" onClick={openChatPicker}>Use another model</button>}
        {isFixable && cli && <SignIn cli={cli} account={account} />}
        {overview && (!isFixable || isFromEnvironment) && <button className="pill is-solid" onClick={() => manageProviders(provider)}>Open Providers</button>}
      </div>
    </section>
  );
}

const Heading = ({ provider, title, text }: { provider: string; title: string; text: string }) => (
  <header className="access-heading">
    <BrandLogo provider={provider} />
    <div>
      <h3 className="card-title">{title}</h3>
      <p>{text}</p>
    </div>
  </header>
);
