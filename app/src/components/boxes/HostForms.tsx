import { useId, useState, type ComponentProps } from "react";
import type { Detection, NewHost, Platform, Setting } from "../../core/boxes/types";
import { textIn } from "../dialogs/form";
import { client } from "./client";
import { Machine } from "./Machine";
import { freeName, isLocal, platforms } from "./placement";
import { change } from "./state";
import { Fact, Heading, Step, Tip, type Flow } from "./Steps";

function BoxField({ label, help, ...input }: ComponentProps<"input"> & { label: string; help?: string | undefined }) {
  const id = useId();
  return (
    <div className="box-field">
      <label className="field">
        <span>{label}</span>
        <input autoComplete="off" spellCheck={false} aria-describedby={help && id} {...input} />
      </label>
      {help && <small id={id}>{help}</small>}
    </div>
  );
}

const NAME = "[a-z0-9]([a-z0-9\\-]{0,30}[a-z0-9])?";
export const NameField = ({ label = "Name", ...input }: { label?: string; defaultValue?: string; placeholder?: string }) => (
  <BoxField label={label} name="name" pattern={NAME} maxLength={32} title="Use lowercase letters, digits and hyphens" required {...input} />
);

interface SettingField {
  readonly name: Setting;
  readonly label: string;
  readonly placeholder: string;
  readonly help?: string;
}
interface HostForm {
  readonly address: { readonly label: string; readonly placeholder: string; readonly pattern: string; readonly help?: string };
  /** Comes before the token. */
  readonly login?: SettingField;
  readonly token?: { readonly label: string; readonly placeholder?: string };
  readonly fields: readonly SettingField[];
  readonly advanced: readonly SettingField[];
}

const settingsOf = (platform: Platform) => {
  const { login, fields, advanced } = forms[platform];
  return { required: [...(login ? [login] : []), ...fields], advanced };
};

const https = (placeholder: string) => ({ label: "Server address", placeholder, pattern: "https://[^/@\\s?#]+/?" });
const desktopHost = (placeholder: string, product: string) => ({
  label: "SSH address", placeholder, pattern: "local|ssh://[^/\\s?#]+/?",
  help: `Enter local to use ${product} where Skydocked runs, or use SSH with a trusted key. A Home in the cloud needs SSH.`,
});

const OWN_IMAGE = "Leave this empty and Skydocked downloads Debian 13.";

const forms: Readonly<Record<Platform, HostForm>> = {
  pve: {
    address: https("https://pve.home.arpa:8006"),
    token: { label: "API token", placeholder: "user@realm!id=secret" },
    fields: [],
    advanced: [
      { name: "node", label: "Node", placeholder: "pve-01", help: "Needed when the cluster has more than one." },
      { name: "storage", label: "Disk storage", placeholder: "local-lvm", help: "Leave this empty and Skydocked picks one." },
      { name: "image", label: "Image", placeholder: "local:import/debian.qcow2", help: OWN_IMAGE },
      { name: "bridge", label: "Network bridge", placeholder: "vmbr0", help: "Leave this empty to use vmbr0." },
    ],
  },
  nas: {
    address: { ...https("https://nas.home.arpa"), help: "Needs TrueNAS 25.10 or later." },
    token: { label: "API key" },
    fields: [
      { name: "storage", label: "Parent dataset", placeholder: "tank/boxes", help: "Skydocked creates the disks inside this dataset." },
      { name: "image", label: "Image", placeholder: "/mnt/tank/images/debian.qcow2", help: "The full path on the TrueNAS system." },
    ],
    advanced: [],
  },
  hv: {
    address: desktopHost("ssh://user@hv01.home.arpa", "Hyper-V"),
    fields: [],
    advanced: [
      { name: "storage", label: "VM folder", placeholder: "D:\\VMs", help: "A folder on the computer that runs Hyper-V." },
      { name: "network", label: "Virtual switch", placeholder: "Default Switch" },
      { name: "image", label: "Image", placeholder: "C:\\Images\\debian-gen2.vhdx", help: OWN_IMAGE },
    ],
  },
  vb: {
    address: desktopHost("ssh://user@lab.home.arpa", "VirtualBox"),
    fields: [],
    advanced: [
      { name: "storage", label: "VM folder", placeholder: "/home/user/vms", help: "A folder on the computer that runs VirtualBox." },
      { name: "image", label: "Image", placeholder: "/home/user/images/debian.vdi", help: OWN_IMAGE },
    ],
  },
  vs: {
    address: https("https://vcenter.home.arpa"),
    login: { name: "user", label: "User", placeholder: "user@vsphere.local" },
    token: { label: "Password" },
    fields: [
      { name: "template", label: "Template", placeholder: "vm-123", help: "The inventory ID of the VM that Skydocked clones. It is in the address of that VM in vCenter." },
    ],
    advanced: [],
  },
  docker: {
    address: {
      label: "Docker address", placeholder: "ssh://user@debian.home.arpa", pattern: "(ssh|unix|npipe)://\\S+",
      help: "Use SSH with a trusted key or enter the Docker socket where Skydocked runs, such as unix:///var/run/docker.sock.",
    },
    fields: [],
    advanced: [],
  },
};

function SettingFields({ platform }: { platform: Platform }) {
  const { fields, advanced } = forms[platform];
  return (
    <>
      {fields.map((field) => <BoxField key={field.name} required {...field} />)}
      {advanced.length > 0 && (
        <details className="box-advanced">
          <summary>Advanced</summary>
          {advanced.map((field) => <BoxField key={field.name} {...field} />)}
        </details>
      )}
    </>
  );
}

function readHost(form: FormData, platform: Platform): NewHost {
  const value = (key: string) => textIn(form, key).trim();
  const host = { name: value("name"), address: value("address") };
  if (platform === "docker") return host;
  const { required, advanced } = settingsOf(platform);
  for (const { name, label } of required) if (!value(name)) throw new Error(`Fill in ${label}.`);
  const settings = Object.fromEntries([...required, ...advanced].filter(({ name }) => value(name)).map(({ name }) => [name, value(name)]));
  const token = value("token");
  return { ...host, platform, settings, ...(token && { token }) };
}

export type Done = (name: string, platform: Platform) => void;

export function attachDetected({ platform, address }: Detection, taken: readonly string[], done: Done, inHome: boolean): Promise<void> {
  const base = inHome ? "home-server" : "this-pc";
  const name = freeName(platform === "docker" ? base : `${base}-${platform}`, taken);
  return change((boxes) => boxes.attach({ name, address, platform })).then(() => done(name, platform));
}

const WHERE: Partial<Record<Platform, string>> = {
  pve: "In Proxmox, select the node, then System, then Certificates. Compare it with the fingerprint of pveproxy-ssl.pem, or of pve-ssl.pem if there is no such row.",
  nas: "In your browser, open the TrueNAS page, select the lock next to the address, and look at the SHA-256 fingerprint of the certificate.",
  vs: "In your browser, open the vCenter page, select the lock next to the address, and look at the SHA-256 fingerprint of the certificate.",
};

interface Unknown {
  readonly host: NewHost;
  readonly certificate: string;
}

function TrustServer({ flow, unknown: { host, certificate }, back, trusted }: { flow: Flow; unknown: Unknown; back: () => void; trusted: (host: NewHost) => void }) {
  const trust = async () => {
    const known = { ...host, settings: { ...host.settings, certificate } };
    await client.check(known);
    trusted(known);
  };
  return (
    <Step flow={{ ...flow, back }} backLabel="Back" confirm="Trust this server" busyLabel="Checking the connection" submit={trust}>
      <Heading title="Is this your server?" note={host.address.startsWith("ssh:")
        ? "Home has not connected to this server before. Compare its key before you trust it."
        : "It uses a certificate that it made itself. That is normal at home, but Skydocked cannot tell whose server it is."} />
      <div className="box-panel">
        <Fact label="Address">{host.address}</Fact>
        <div className="box-fingerprint"><span>SHA-256 fingerprint</span><code>{certificate}</code></div>
      </div>
      <Tip callout>{host.address.startsWith("ssh:")
        ? <>On that server, run <code>ssh-keygen -lf</code> with its host key file, such as <code>/etc/ssh/ssh_host_ed25519_key.pub</code>, and compare the result.</>
        : <>{host.platform && WHERE[host.platform]} Skydocked has not sent your {host.platform === "vs" ? "password" : "token"} yet.</>}</Tip>
    </Step>
  );
}

function HostReady({ flow, host, back }: { flow: Flow; host: NewHost; back: () => void }) {
  const platform = host.platform ?? "docker";
  const { required, advanced } = settingsOf(platform);
  const save = async () => {
    await change((boxes) => boxes.attach(host));
    flow.home(`${host.name} saved. Check its status before creating a computer.`, host.name);
  };
  return (
    <Step flow={{ ...flow, back }} backLabel="Back" confirm="Save host" busyLabel="Saving the host" submit={save}>
      <Heading title="Host connected" note="The connection works. Save the host to see its status and available computers." />
      <div className="box-panel">
        <div className="box-line box-machine"><Machine local={isLocal(host)} /><div><h3>{host.name}</h3><small>{platforms[platform]}</small></div></div>
        <Fact label="Address">{host.address}</Fact>
        {[...required, ...advanced].map(({ name, label }) => host.settings?.[name] && <Fact key={name} label={label}>{host.settings[name]}</Fact>)}
      </div>
    </Step>
  );
}

export function AddHost({ flow }: { flow: Flow }) {
  const [platform, setPlatform] = useState<Platform>("pve");
  const [checked, setChecked] = useState<NewHost | null>(null);
  const [unknown, setUnknown] = useState<Unknown | null>(null);
  const { address, login, token } = forms[platform];
  const check = async (form: FormData) => {
    const host = readHost(form, platform);
    // Adding a server again gives it a new token or certificate.
    const isTaken = flow.data.hosts.some((each) => each.name === host.name && (!token || each.platform !== platform || each.address !== host.address));
    if (isTaken) throw new Error("You already have a host with that name.");
    const certificate = await client.check(host);
    if (certificate) setUnknown({ host, certificate });
    else setChecked(host);
  };
  return (
    <>
      <div hidden={!!checked || !!unknown}>
        <Step flow={flow} submit={check} confirm="Check connection" busyLabel="Checking the connection">
          <Heading title="Add host" note={flow.data.network ? "Use an address on your own network. Allow it in the connector there first."
            : flow.data.inHome
            ? "The Home server connects to this host and keeps its credentials. Local addresses and sockets refer to the Home server. To use your PC, enter an SSH address reachable from Home."
            : "Connect to a computer on your network or a remote server."} />
          <div className="box-panel">
            <label className="field"><span>Platform</span>
              <select name="platform" value={platform} onChange={(event) => setPlatform(event.target.value as Platform)}>
                {Object.entries(platforms).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <NameField label="Host name" placeholder="homelab" />
            <div key={platform} className="box-fields">
              <BoxField name="address" maxLength={500} title={`Enter an address such as ${address.placeholder}`} required {...address} />
              {login && <BoxField required {...login} />}
              {token && <BoxField type="password" name="token" maxLength={8000} required {...token} />}
              <SettingFields platform={platform} />
            </div>
          </div>
          <Tip>
            {platform === "docker" && <>To prepare a new Debian 13 server, run <code>scripts/proxmox-box-host.sh</code> on it first. </>}
            The check does not create a computer. It can take half a minute.
          </Tip>
        </Step>
      </div>
      {unknown && !checked && <TrustServer flow={flow} unknown={unknown} back={() => setUnknown(null)} trusted={setChecked} />}
      {checked && <HostReady flow={flow} host={checked} back={() => { setChecked(null); setUnknown(null); }} />}
    </>
  );
}
