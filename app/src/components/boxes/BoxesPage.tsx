import { useEffect, useState, type ReactNode } from "react";
import type { Box, BoxHost, Detection, Target } from "../../core/boxes/types";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { isSimulated, troubleOf } from "../../native/bridge";
import { closeDialog, openMenu, toast } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { ByoCloudPage } from "../byo-boxes/ByoCloudPage";
import { ask } from "../dialogs/form";
import { Icon } from "../Icon";
import { AssignBot, BotSettings, ChangeDefault, Roster, Tag } from "./Assignments";
import "./boxes.css";
import { client, type BoxesClient } from "./client";
import { NewComputer } from "./Computer";
import { openConnect, openScreen } from "./ConnectDialog";
import { AddHost, attachDetected, type Done } from "./HostForms";
import { BoxIcon, Machine, PlatformIcon } from "./Machine";
import { NetworkSetup } from "./NetworkSetup";
import { directory, isLocal, listOf, platformOf, platforms, runsAs, type Directory, type SelectedTarget } from "./placement";
import { changeOrTell, useOverview, usePolling, useTrouble } from "./state";
import { Heading, Tip, type Flow } from "./Steps";
import { badgeOf, canCreate, hasFailed, noteOf } from "./words";

type Page =
  | { readonly kind: "hosts" | "roster" | "add" }
  | { readonly kind: "new"; readonly host: string }
  | { readonly kind: "bot"; readonly id: string; readonly fromRoster: boolean }
  | { readonly kind: "assign"; readonly target: SelectedTarget }
  | { readonly kind: "default"; readonly target: SelectedTarget | null };

/** The place of BYO Cloud in the list of hosts, and what `find` calls it. A host name has no capitals, so no host has this one. */
export const BYO_CLOUD = "BYO Cloud";

interface Shown {
  readonly data: Directory;
  readonly open: (page: Page) => void;
}

const confirmDelete = (host: string, box: string, destroy: () => void) =>
  ask({
    title: `Delete ${box}?`,
    text: `This deletes the computer on ${host} with its files, its conversations and its sign-ins. You cannot undo it.`,
    confirm: "Delete",
    danger: true,
    onSubmit: () => {
      closeDialog();
      destroy();
    },
  });

const confirmDetach = (host: string) =>
  ask({
    title: `Detach ${host}?`,
    text: "Its computers keep running. Add the host again to see them here.",
    confirm: "Detach",
    onSubmit: () => {
      closeDialog();
      void changeOrTell((boxes) => boxes.detach(host));
    },
  });

/** agentd would refuse, so this says which Bots are in the way and leads to where they can move. */
function askToMoveFirst({ data, open }: Shown, action: string, targets: readonly Target[]) {
  const bots = data.bots.filter(({ id }) => targets.some((target) => data.members(target).some((member) => member.id === id)));
  const isDefault = targets.some((target) => data.defaultBox?.host === target.host && data.defaultBox.box === target.box);
  ask({
    title: `${isDefault ? "The default computer" : targets.length === 1 ? targets[0]!.box : "This host"} is in use`,
    text: [
      bots.length > 0 && `${listOf(bots)} ${bots.length === 1 ? "works" : "work"} here.`,
      `${isDefault ? `Stop using ${data.defaultBox!.box} as the default` : "Choose another computer for each of them"}, then ${action}.`,
    ].filter(Boolean).join(" "),
    confirm: isDefault ? "Change the default" : "Open bot assignments",
    onSubmit: () => {
      closeDialog();
      open(isDefault ? { kind: "default", target: null } : { kind: "roster" });
    },
  });
}

function Members({ data, open, target, box }: Shown & { target: SelectedTarget; box: Box }) {
  const members = data.members(target);
  if (members.length) {
    return members.map((bot) => (
      <div key={bot.id} className="box-seat">
        <button className="box-member" data-bot={bot.id} onClick={() => open({ kind: "bot", id: bot.id, fromRoster: false })}>
          <Avatar bot={bot} size="28px" />
          <span className="box-grow"><b>{bot.name}</b></span>
          <Icon name="chevronRight" size={15} />
        </button>
        {box.state === "running" && (
          <button className="box-text box-screen" data-screen={bot.id} aria-label={`Open ${bot.name}’s screen`} disabled={data.inHome} onClick={() => openScreen(bot)}>
            <BoxIcon name="monitor" />Screen
          </button>
        )}
      </div>
    ));
  }
  if (hasFailed(box)) return null;
  const owner = data.owner(target);
  const bot = data.bots.find(({ id }) => id === owner);
  if (owner && !bot) return <p className="box-vacant">Reserved for a bot that is archived or deleted.</p>;
  return (
    <button className="box-member" data-assign={target.box} onClick={() => open({ kind: "assign", target })}>
      {bot ? <Avatar bot={bot} size="28px" /> : <Icon name="plus" size={16} />}
      <span className="box-grow">{bot ? `Move ${bot.name} back here` : "Assign a bot"}</span>
      <Icon name="chevronRight" size={15} />
    </button>
  );
}

function Computer({ data, open, host, box }: Shown & { host: BoxHost; box: Box }) {
  const [busy, setBusy] = useState<string | null>(null);
  const { name, state, detail } = box;
  const target = { host: host.name, box: name, instanceId: box.instanceId };
  const isPrivate = !!data.owner(target);
  const isDefault = data.defaultBox?.host === host.name && data.defaultBox.box === name;
  const members = data.members(target);
  const failed = hasFailed(box);
  const run = (label: string, action: (boxes: BoxesClient) => Promise<void>) => {
    setBusy(label);
    void changeOrTell(action).finally(() => setBusy(null));
  };
  const remove = () => {
    if (!failed && data.inUse(target)) askToMoveFirst({ data, open }, `delete ${name}`, [target]);
    else {
      const { instanceId } = box;
      if (!instanceId) return toast("Update Skydocked on the server and refresh the list before deleting this computer.");
      confirmDelete(data.placeOf(host.name), name, () => run("Deleting", (boxes) => boxes.destroy(host.name, name, instanceId)));
    }
  };
  const more = (anchor: HTMLElement) => openMenu(anchor, [
    ...(isDefault ? [{ label: "Stop using as default", run: () => open({ kind: "default", target: null }) }] : []),
    ...(state === "running" || state === "unhealthy" ? [{ label: "Stop", run: () => run("Stopping", (boxes) => boxes.stop(host.name, name)) }] : []),
    { label: "Delete", danger: true, run: remove },
  ], { side: "end", width: 200 });
  return (
    <article className="box-shell" data-computer={name}>
      <div className="box-line box-shell-head">
        <div className="box-grow">
          <div className="box-line box-name"><h4>{name}</h4><Tag label={isPrivate ? "Private" : isDefault ? "Default" : "Shared"} /></div>
          <small className="box-line">
            <span className="box-badge" data-box={name} data-state={state} role="status">{busy ?? badgeOf(box)}</span>
            <span>{runsAs(host)}</span>
            <span>{members.length === 0 ? "No bots" : members.length === 1 ? "1 bot" : `${members.length} bots`}</span>
          </small>
        </div>
        <div className="box-line box-tools">
          {!isPrivate && !isDefault && !failed && (
            <button className="box-text" data-default={name} disabled={busy !== null} onClick={() => open({ kind: "default", target })}>Set as default</button>
          )}
          {state === "stopped" && (
            <button className="pill" data-start={name} aria-label={`Start ${name}`} disabled={busy !== null} onClick={() => run("Starting", (boxes) => boxes.start(host.name, name))}>Start</button>
          )}
          {(state === "running" || (state === "unhealthy" && !failed)) && (
            <button className="pill" data-connect={name} aria-label={`Connect to ${name}`} disabled={data.inHome || busy !== null} onClick={() => openConnect(host.name, name)}>Connect</button>
          )}
          {box.conflict && isDefault && (
            <button className="box-text" onClick={() => open({ kind: "default", target: null })}>Stop using as default</button>
          )}
          {box.conflict ? null : failed ? (
            <button className="pill" data-delete={name} aria-label={`Delete ${name}`} disabled={busy !== null} onClick={remove}>Delete</button>
          ) : <button className="box-more" data-more={name} aria-label={`More actions for ${name}`} aria-haspopup="menu" disabled={busy !== null} onClick={(event) => more(event.currentTarget)}>
            <Icon name="more" size={17} />
          </button>}
        </div>
      </div>
      {detail && <p className={failed ? "box-detail boxes-trouble" : "box-detail"} data-detail={name}>{detail}</p>}
      <Members data={data} open={open} target={target} box={box} />
    </article>
  );
}

function Attached({ data, open, host }: Shown & { host: BoxHost }) {
  const inUse = host.boxes.map((box) => ({ host: host.name, box: box.name })).filter(data.inUse);
  const detach = () => inUse.length ? askToMoveFirst({ data, open }, `detach ${host.name}`, inUse) : confirmDetach(host.name);
  return (
    <li>
      <PlatformIcon platform={platformOf(host)} />
      <div className="box-grow"><b>{platforms[platformOf(host)]}</b><small className={host.status.state === "error" ? "boxes-trouble" : undefined}>{noteOf(host, data.inHome)}</small></div>
      <button className="box-text" data-detach={host.name} aria-label={`Detach ${host.name}`} onClick={detach}>Detach</button>
    </li>
  );
}

function Detected({ data, item, done }: { data: Directory; item: Detection; done: Done }) {
  const [busy, setBusy] = useState(false);
  const attach = () => {
    setBusy(true);
    attachDetected(item, data.hosts.map(({ name }) => name), done, data.inHome).catch((error: unknown) => toast(troubleOf(error))).finally(() => setBusy(false));
  };
  return (
    <li data-detected={item.platform}>
      <PlatformIcon platform={item.platform} />
      <div className="box-grow"><b>{platforms[item.platform]}</b><small>{item.detail}</small></div>
      {item.available && (
        <button className="pill" data-attach={item.platform} aria-label={`Attach ${platforms[item.platform]}`} disabled={busy} onClick={attach}>{busy ? "Checking" : "Attach"}</button>
      )}
    </li>
  );
}

type Discovery = ReturnType<typeof useDiscovery>;

/** What agentd finds on its machine. It looks when Boxes opens, and again on request. A row that came later would move the buttons below it. */
function useDiscovery() {
  const [found, setFound] = useState<readonly Detection[] | null>(null);
  const [scans, setScans] = useState(0);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const scan = () => {
    setBusy(true);
    setTrouble("");
    void client.discovery()
      .then((detected) => {
        setFound(detected);
        setScans((count) => count + 1);
      }, (error: unknown) => setTrouble(troubleOf(error)))
      .finally(() => setBusy(false));
  };
  useEffect(scan, []);
  return { found, scans, busy, trouble, scan };
}

function LocalPlatforms({ data, open, discovery, done }: Shown & { discovery: Discovery; done: Done }) {
  const { found, scans, busy, trouble, scan } = discovery;
  const fresh = found?.filter((item) => !data.local.some((host) => platformOf(host) === item.platform && host.address === item.address));
  return (
    <section className="box-platforms">
      <div className="box-line">
        <span className="box-grow" role="status">{busy ? `Looking on ${data.here}` : scans > 1 ? "Detected just now" : `Detected on ${data.here}`}</span>
        <button className="box-text" data-action="scan" disabled={busy} onClick={scan}><Icon name="refresh" size={14} />Scan again</button>
      </div>
      <ul>
        {data.local.map((host) => <Attached key={host.name} data={data} open={open} host={host} />)}
        {fresh?.map((item) => <Detected key={`${item.platform} ${item.address}`} data={data} item={item} done={done} />)}
      </ul>
      {trouble && <p className="boxes-trouble" role="alert">{trouble}</p>}
      {fresh?.length === 0 && data.local.length === 0 && <p>Nothing found. Start Docker, VirtualBox or Hyper-V on {data.here} and scan again, or add another computer as a host.</p>}
    </section>
  );
}

function HostDetail({ data, open, host, children }: Shown & { host: BoxHost | undefined; children: ReactNode }) {
  const hosts = host ? [host] : data.local;
  const ready = hosts.some(({ status }) => status.state === "ready");
  const creator = hosts.find(canCreate);
  const computers = hosts.flatMap((each) => each.boxes.map((box) => ({ host: each, box })));
  const anyShared = computers.some(({ host: each, box }) => !data.owner({ host: each.name, box: box.name }));
  return (
    <section className="box-details" aria-label={host?.name ?? data.machine}>
      <div className="box-line box-machine">
        <Machine local={!host} />
        <div>
          <div className="box-line box-name">
            <h3>{host?.name ?? data.machine}</h3>
            {hosts.length > 0 && <span className="box-badge" data-state={ready ? "running" : "unhealthy"}>{creator && platformOf(creator) !== "docker" ? "Ready to provision" : ready ? "Connected" : "Unavailable"}</span>}
          </div>
          <small>{host?.address ?? (data.network ? "Bots can use computers here while it is connected, also when this PC is off." : `Bots can use its computers while ${data.here} is online.`)}</small>
        </div>
      </div>
      {children}
      <div className="box-line box-computers">
        <h3 className="box-grow">Computers</h3>
        <button className="pill is-solid" data-action="new-computer" disabled={!creator} onClick={() => creator && open({ kind: "new", host: creator.name })}>
          <Icon name="plus" size={14} />New computer
        </button>
      </div>
      {data.inHome && computers.length > 0 && <Tip>Connect and Screen need a desktop link on the computer running Skydocked. Home cannot forward those links to this device.</Tip>}
      {computers.map(({ host: each, box }) => <Computer key={`${each.name} ${box.name}`} data={data} open={open} host={each} box={box} />)}
      {computers.length === 0 && (
        <p className="box-empty">{creator ? "No computers here yet. Create the first one and Skydocked sets it up for you." : hosts.length ? "This host cannot create a computer now." : data.network ? "Choose a host to see its computers." : `Attach a platform above to create computers on ${data.here}.`}</p>
      )}
      {computers.length > 0 && (
        <Tip>{anyShared
          ? "Bots on the same computer share files and installed software. Each bot has its own screen and its own browser sign-ins."
          : "A private computer has one bot. No other bot can reach its files."}</Tip>
      )}
    </section>
  );
}

function Hosts({ data, open, discovery, selected, select, message, done }: Shown & {
  discovery: Discovery; selected: string; select: (host: string) => void; message: string; done: Done;
}) {
  const inCloud = selected === BYO_CLOUD;
  const remote = data.hosts.filter((host) => !isLocal(host));
  const host = remote.find(({ name }) => name === selected);
  const tab = (name: string, label: string, note: string, icon: ReactNode) => (
    <button className="box-host" data-host={name || "this-pc"} aria-pressed={!inCloud && (host?.name ?? "") === name} onClick={() => select(name)}>
      {icon}<span className="box-grow"><b>{label}</b><small>{note}</small></span>
    </button>
  );
  return (
    <>
      <div className="box-line box-bar">
        <span className="box-crumb"><Icon name="window" size={15} />Settings<Icon name="chevronRight" size={12} /><b>Boxes</b></span>
        <button className="box-text" data-action="roster" onClick={() => open({ kind: "roster" })}><Icon name="people" size={15} />Bot assignments</button>
      </div>
      {message && <p className="box-success" role="status"><Icon name="check" size={16} />{message}</p>}
      <Heading title="Your hosts" {...(isSimulated && { note: "Simulated. Nothing runs here." })} {...(data.inHome && { note: data.network ? "Home checks these hosts and keeps their credentials." : "The Home server checks hosts and stores their credentials. To use your computer, add its SSH address." })}>
        <button className="pill" data-action="add-host" onClick={() => open({ kind: "add" })}><Icon name="plus" size={14} />Add host</button>
      </Heading>
      <div className="box-master">
        <nav className="box-rail" aria-label="Hosts">
          {tab("", data.machine, data.network ? (data.network.connected ? "Connected" : "Not connected") : data.local.map((each) => platforms[platformOf(each)]).join(", ") || "Nothing attached", <BoxIcon name="monitor" />)}
          {remote.map((each) => (
            <div key={each.name}>{tab(each.name, each.name, each.status.state === "error" ? "Not available" : platforms[platformOf(each)], <BoxIcon name={platformOf(each) === "docker" ? "disk" : "server"} />)}</div>
          ))}
          <hr />
          <button className="box-host is-cloud" data-action="byo-cloud" aria-pressed={inCloud} onClick={() => select(BYO_CLOUD)}>
            <BoxIcon name="cloud" /><span className="box-grow"><b>BYO Cloud</b><small>Fly.io, Hetzner</small></span>
          </button>
        </nav>
        {inCloud ? <section className="box-details" aria-label={BYO_CLOUD}><ByoCloudPage /></section> : <HostDetail key={host?.name ?? ""} data={data} open={open} host={host}>
          {host ? (
            <section className="box-platforms"><span>Platform</span><ul><Attached data={data} open={open} host={host} /></ul></section>
          ) : data.network ? <NetworkSetup network={data.network} hasHosts={data.hosts.length > 0} /> : <LocalPlatforms data={data} open={open} discovery={discovery} done={done} />}
        </HostDetail>}
      </div>
    </>
  );
}

function Content({ data, first }: { data: Directory; first: string }) {
  const [page, open] = useState<Page>({ kind: "hosts" });
  const [selected, setSelected] = useState(first);
  const [message, setMessage] = useState("");
  const discovery = useDiscovery();
  const home = (text = "", host = selected) => {
    setMessage(text);
    setSelected(host);
    open({ kind: "hosts" });
  };
  const flow: Flow = { data, home, back: () => home() };
  const bot = page.kind === "bot" && data.bots.find(({ id }) => id === page.id);
  if (bot && page.kind === "bot") {
    return <BotSettings key={bot.id} flow={page.fromRoster ? { ...flow, back: () => open({ kind: "roster" }) } : flow} bot={bot} fromRoster={page.fromRoster} />;
  }
  switch (page.kind) {
    case "roster": return <Roster flow={flow} edit={(id) => open({ kind: "bot", id, fromRoster: true })} />;
    case "add": return <AddHost flow={flow} />;
    case "new": return <NewComputer flow={flow} host={page.host} />;
    case "assign": return <AssignBot flow={flow} target={page.target} />;
    case "default": return <ChangeDefault flow={flow} target={page.target} />;
    default: return (
      <Hosts data={data} open={open} discovery={discovery} selected={selected} select={(host) => home("", host)} message={message}
        done={(name, platform) => home(`${platforms[platform]} attached. Check its status before creating a computer.`, name)} />
    );
  }
}

function HostManagement({ find, location }: { find?: string | undefined; location: "local" | "home" }) {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const bots = useWorld((world) => world.bots);
  return (
    <div className="boxes-page">
      {trouble && <p className="boxes-trouble" role="alert">{trouble}</p>}
      {overview ? <Content data={directory(overview.hosts, overview.placement, bots, location, overview.network)} first={find === BYO_CLOUD ? find : ""} />
        : <><Heading title="Your hosts" />{trouble ? <section aria-label={BYO_CLOUD}><h3>{BYO_CLOUD}</h3><ByoCloudPage /></section> : <p role="status">Looking at your hosts</p>}</>}
    </div>
  );
}

export function BoxesPage({ find }: { find?: string | undefined }) {
  const access = useHomeCapabilities();
  if (access.kind === "local" || (access.kind === "home" && access.boxes)) {
    return <HostManagement find={find} location={access.kind} />;
  }
  return (
    <div className="boxes-page">
      <Heading title="Your hosts" />
      {access.kind === "loading" && <p role="status">Checking which hosts Home can use…</p>}
      {access.kind === "unavailable" && <p className="boxes-trouble" role="alert">{access.message}</p>}
      {access.kind === "home" && (
        <>
          <Tip callout>{access.deployment === "managed"
            ? "Your Skydocked Home needs an update before it can use hosts on your network. Until then, use BYO Cloud below."
            : <>Host management is off. On a dedicated private Home server, the owner can set <code>SKYDOCKED_PRIVATE_HOME_BOXES=1</code> and restart Skydocked. This lets signed-in devices control hosts and their computers.</>}</Tip>
          {access.byoBoxes && <section aria-label={BYO_CLOUD}><h3>{BYO_CLOUD}</h3><ByoCloudPage /></section>}
        </>
      )}
    </div>
  );
}
