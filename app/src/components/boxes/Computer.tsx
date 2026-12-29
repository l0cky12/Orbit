import { useState } from "react";
import type { Bot } from "../../core/types";
import { Icon } from "../Icon";
import { NameField } from "./HostForms";
import { BoxIcon, Machine } from "./Machine";
import { freeName, isLocal, platformOf, runsAs } from "./placement";
import { change } from "./state";
import { Fact, Heading, Option, Step, Tip, type Flow } from "./Steps";
import { canCreate } from "./words";

export function BotPicker({ bots, value, onPick, optional = false }: {
  bots: readonly Bot[]; value: string; onPick: (id: string) => void; optional?: boolean;
}) {
  return (
    <label className="field"><span>Assign bot</span>
      <select name="bot" required={!optional} value={value} onChange={(event) => onPick(event.target.value)}>
        {optional && <option value="">Choose later</option>}
        {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
      </select>
    </label>
  );
}

/** `suggested` can hold any text, because Bots have free names and computers do not. */
export function useComputerDraft(flow: Flow, initial: string, suggested = "") {
  const hosts = flow.data.hosts.filter(canCreate);
  const [selected, select] = useState(initial);
  const host = hosts.find(({ name }) => name === selected) ?? hosts[0];
  const [name, setName] = useState(() => {
    const plain = suggested.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28).replace(/^-|-$/g, "");
    return freeName(plain || "workspace", flow.data.hosts.flatMap(({ boxes }) => boxes.map((box) => box.name)));
  });
  const [review, setReview] = useState(false);
  const prepare = (form: FormData) => {
    const value = String(form.get("name")).trim();
    if (host?.boxes.some((box) => box.name === value)) throw new Error("This host already has a computer with that name.");
    setName(value);
    setReview(true);
  };
  const local = hosts.filter(isLocal);
  const fields = host ? (
    <div className="box-panel">
      <NameField placeholder="workspace" defaultValue={name} />
      <label className="field"><span>Host</span>
        <select name="host" value={isLocal(host) ? "" : host.name} onChange={(event) => select(event.target.value || local[0]!.name)}>
          {local.length > 0 && <option value="">This PC</option>}
          {hosts.filter((item) => !isLocal(item)).map((item) => <option key={item.name}>{item.name}</option>)}
        </select>
      </label>
      <label className="field"><span>Run as</span>
        <select name="runAs" value={host.name} onChange={(event) => select(event.target.value)}>
          {(isLocal(host) ? local : [host]).map((item) => (
            <option key={item.name} value={item.name}>{runsAs(item)}{isLocal(host) && local.length > 1 ? ` · ${item.name}` : ""}</option>
          ))}
        </select>
      </label>
    </div>
  ) : <Tip>None of your hosts can create a computer now. Add a host, or check the ones you have.</Tip>;
  return { host, fields, prepare, name, review, back: () => setReview(false) };
}

export function ReviewComputer({ flow, draft, bot, isPrivate }: {
  flow: Flow; draft: ReturnType<typeof useComputerDraft>; bot: Bot | undefined; isPrivate: boolean;
}) {
  const { name, host, back } = draft;
  const place = host && flow.data.placeOf(host.name);
  if (!host) return <Tip>This host is unavailable.</Tip>;
  const docker = platformOf(host) === "docker";
  const create = async () => {
    await change((boxes) => boxes.provision(host.name, name, bot?.id ?? null, isPrivate));
    flow.home(`Setup of ${name} started.${bot ? ` ${bot.name} works there from now on.` : ""}`, host.name);
  };
  return (
    <Step flow={{ ...flow, back }} backLabel="Back" submit={create} confirm={docker ? "Create container" : "Create VM"}
      busyLabel={docker ? "Creating container" : "Creating virtual machine"} disabled={isPrivate && !bot}>
      <Heading title="Review computer" note={`Skydocked will create one ${docker ? "container" : "virtual machine"} on ${place}.`} />
      <div className="box-panel">
        <div className="box-line box-machine"><Machine local={isLocal(host)} /><div><h3>{name}</h3><small>{place} · {runsAs(host)}</small></div></div>
        <Fact label="Access">{isPrivate ? "Private" : "Shared"}</Fact>
        <Fact label="Bot">{bot?.name ?? "Assign later"}</Fact>
        {host.settings?.image && <Fact label="Image">{host.settings.image}</Fact>}
        {host.settings?.template && <Fact label="Template">{host.settings.template}</Fact>}
        {host.settings?.storage && <Fact label="Storage">{host.settings.storage}</Fact>}
        {host.settings?.network && <Fact label="Network">{host.settings.network}</Fact>}
        {host.settings?.bridge && <Fact label="Bridge">{host.settings.bridge}</Fact>}
      </div>
      <Tip callout>
        {!docker && "A new virtual machine takes a few minutes to set up. "}
        {docker && "This container shares the Docker host kernel. "}
        {docker && host.status.state === "ready" && !host.status.hasImage && "Docker downloads the desktop image first, so this can take a few minutes. "}
        {bot && `${bot.name} keeps its conversations. Its files and browser sign-ins stay where they are now. `}
        {isLocal(host) ? "This PC must stay awake." : "The host must stay online."}
      </Tip>
    </Step>
  );
}

export function NewComputer({ flow, host }: { flow: Flow; host: string }) {
  const draft = useComputerDraft(flow, host);
  const [isPrivate, setPrivate] = useState(false);
  const [id, setBot] = useState("");
  const bots = flow.data.bots.filter((bot) => !isPrivate || !flow.data.reserved(bot.id));
  const bot = bots.find((item) => item.id === id) ?? (isPrivate ? bots[0] : undefined);
  if (draft.review) return <ReviewComputer flow={flow} draft={draft} bot={bot} isPrivate={isPrivate} />;
  return (
    <Step flow={flow} submit={draft.prepare} confirm="Review computer" disabled={!draft.host || (isPrivate && !bot)}>
      <Heading title="New computer" note="Skydocked creates the computer and sets up its desktop." />
      {draft.fields}
      <div className="box-group">
        <Option title="Shared computer" note="Bots share files and installed software. Each has its own screen and browser sign-ins." icon={<Icon name="people" />}
          name="access" value="shared" checked={!isPrivate} onChange={() => setPrivate(false)} />
        <Option title="Private computer" note="Only the assigned bot can use this computer." icon={<BoxIcon name="lock" />}
          name="access" value="private" checked={isPrivate} onChange={() => setPrivate(true)} />
      </div>
      {isPrivate && !bot ? <Tip>Every bot already has a private computer.</Tip> : (
        <div className="box-panel"><BotPicker bots={bots} value={bot?.id ?? ""} onPick={setBot} optional={!isPrivate} /></div>
      )}
    </Step>
  );
}
