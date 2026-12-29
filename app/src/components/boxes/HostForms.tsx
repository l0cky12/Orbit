import { useId, useState, type ComponentProps } from "react";
import type { Detection, NewHost, Platform, Setting } from "../../core/boxes/types";
import { openDialog } from "../../ui/overlay-state";
import { SubmitForm, textIn } from "../dialogs/form";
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
  help: `Skydocked connects with your SSH key. Enter local to use ${product} on this PC.`,
});

const forms: Readonly<Record<Platform, HostForm>> = {
  pve: {
    address: https("https://pve.home.arpa:8006"),
    token: { label: "API token", placeholder: "user@realm!id=secret" },
    fields: [
      { name: "node", label: "Node", placeholder: "pve-01" },
      { name: "image", label: "Image", placeholder: "local:import/debian.qcow2", help: "An import volume on this node, not a path on this PC." },
      { name: "storage", label: "Disk storage", placeholder: "local-lvm" },
    ],
    advanced: [{ name: "bridge", label: "Network bridge", placeholder: "vmbr0", help: "Leave this empty to use vmbr0." }],
  },
  nas: {
    address: { ...https("https://nas.home.arpa"), help: "Needs TrueNAS 25.10 or later." },
    token: { label: "API key" },
    fields: [
      { name: "storage", label: "Parent dataset", placeholder: "tank/boxes", help: "Skydocked creates the disks inside this dataset." },
      { name: "image", label: "Image", placeholder: "/mnt/tank/images/debian.qcow2", help: "The full path on the TrueNAS system, not on this PC." },
    ],
    advanced: [],
  },
  hv: {
    address: desktopHost("ssh://user@hv01.home.arpa", "Hyper-V"),
    fields: [{ name: "image", label: "Image", placeholder: "C:\\Images\\debian-gen2.vhdx", help: "The full path of a Generation 2 cloud image (.vhdx) on the computer that runs Hyper-V." }],
    advanced: [
      { name: "storage", label: "VM folder", placeholder: "D:\\VMs", help: "A folder on the computer that runs Hyper-V." },
      { name: "network", label: "Virtual switch", placeholder: "Default Switch" },
    ],
  },
  vb: {
    address: desktopHost("ssh://user@lab.home.arpa", "VirtualBox"),
    fields: [{ name: "image", label: "Image", placeholder: "/home/user/images/debian.vdi", help: "The full path of a cloud image (.vdi, .vhd or .vmdk) on the computer that runs VirtualBox." }],
    advanced: [
      { name: "storage", label: "VM folder", placeholder: "/home/user/vms", help: "A folder on the computer that runs VirtualBox." },
      { name: "network", label: "Network adapter", placeholder: "eth0" },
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
      help: "Skydocked connects with your SSH key. For Docker on this PC, enter its socket, such as unix:///var/run/docker.sock.",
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

/** Docker needs nothing else. A hypervisor also needs an image, so it asks for that first. */
export function attachDetected({ platform, address }: Detection, taken: readonly string[], done: Done): Promise<void> {
  const name = freeName(platform === "docker" ? "this-pc" : `this-pc-${platform}`, taken);
  if (platform === "docker") return change((boxes) => boxes.attach({ name, address })).then(() => done(name, platform));
  openDialog({
    className: "dialog-small dialog-boxes",
    title: `Use ${platforms[platform]} on this PC`,
    body: (
      <SubmitForm troubleClass="boxes-trouble" confirm="Attach" busyLabel="Checking" submit={async (form) => {
        const host = { ...readHost(form, platform), address };
        await change((boxes) => boxes.attach(host));
        done(host.name, platform);
      }}>
        <p>This PC must stay awake while bots use its computers.</p>
        <NameField label="Host name" defaultValue={name} />
        <SettingFields platform={platform} />
      </SubmitForm>
    ),
  });
  return Promise.resolve();
}

function HostReady({ flow, host, back }: { flow: Flow; host: NewHost; back: () => void }) {
  const platform = host.platform ?? "docker";
  const { required, advanced } = settingsOf(platform);
  const save = async () => {
    await change((boxes) => boxes.attach(host));
    flow.home(`${host.name} added. You can now create a computer.`, host.name);
  };
  return (
    <Step flow={{ ...flow, back }} backLabel="Back" confirm="Save host" busyLabel="Saving the host" submit={save}>
      <Heading title="Host connected" note="The connection works. Save the host to create computers on it." />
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
  const { address, login, token } = forms[platform];
  const check = async (form: FormData) => {
    const host = readHost(form, platform);
    if (flow.data.hosts.some(({ name }) => name === host.name)) throw new Error("You already have a host with that name.");
    await client.check(host);
    setChecked(host);
  };
  return (
    <>
      <div hidden={!!checked}>
        <Step flow={flow} submit={check} confirm="Check connection" busyLabel="Checking the connection">
          <Heading title="Add host" note="Connect to a computer on your network or a remote server." />
          <div className="box-panel">
            <label className="field"><span>Platform</span>
              <select name="platform" value={platform} onChange={(event) => setPlatform(event.target.value as Platform)}>
                {Object.entries(platforms).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <NameField label="Host name" placeholder="homelab" />
            <div key={platform} className="box-fields">
              <BoxField name="address" title={`Enter an address such as ${address.placeholder}`} required {...address} />
              {login && <BoxField required {...login} />}
              {token && <BoxField type="password" name="token" required {...token} />}
              <SettingFields platform={platform} />
            </div>
          </div>
          <Tip>
            {platform === "docker" && <>To prepare a new Debian 13 server, run <code>scripts/proxmox-box-host.sh</code> on it first. </>}
            The check does not create a computer. It can take half a minute.
          </Tip>
        </Step>
      </div>
      {checked && <HostReady flow={flow} host={checked} back={() => setChecked(null)} />}
    </>
  );
}
