import { useState } from "react";
import type { Detection, NewHost, Platform } from "../../core/boxes/types";
import { openDialog } from "../../ui/overlay-state";
import { Field, SubmitForm, textIn } from "../dialogs/form";
import { client } from "./client";
import { Machine } from "./Machine";
import { platforms } from "./placement";
import { change } from "./state";
import { Fact, Heading, Step, Tip, type Flow } from "./Steps";

export const NameField = (props: { placeholder: string; defaultValue?: string }) => (
  <Field label="Name" name="name" pattern="[a-z0-9]([a-z0-9\-]{0,30}[a-z0-9])?" title="Lowercase letters, digits and hyphens" required {...props} />
);

const addressExamples = {
  docker: "ssh://orbit@debian.home.arpa",
  hv: "ssh://user@hv01.home.arpa",
  vb: "ssh://user@lab.home.arpa",
  pve: "https://pve.home.arpa:8006",
  nas: "https://nas.home.arpa",
  vs: "https://vcenter.home.arpa",
};
const fields = {
  image: "Guest image", network: "Network", storage: "Storage", node: "Node",
  user: "User", template: "Template", bridge: "Bridge",
};
type GuestField = keyof typeof fields;
type Guest = Exclude<Platform, "docker">;
const guests: Record<Guest, { required: Partial<Record<GuestField, string>>; help: string }> = {
  pve: {
    required: { node: "pve-01", image: "local:import/debian.qcow2", storage: "local-lvm" },
    help: "Use an import volume on storage that also accepts ISO images. The default bridge is vmbr0.",
  },
  nas: {
    required: { storage: "tank/boxes", image: "/mnt/tank/images/debian.qcow2" },
    help: "TrueNAS 25.10 needs direct IPv4 access to the management interface. Enter the parent dataset for storage.",
  },
  vs: {
    required: { user: "user@vsphere.local", template: "vm-123" },
    help: "Enter the inventory ID of a powered-off VM with DHCP, open-vm-tools and cloud-init VMware customization.",
  },
  hv: { required: { image: "Path to a Gen 2 VHDX" }, help: "Use a Generation 2 VHDX with hv_kvp_daemon." },
  vb: { required: { image: "Path to a VDI, VHD or VMDK" }, help: "Install Guest Additions in the VM. Remote hosts need a network bridge." },
};

function GuestFields({ platform, local = false }: { platform: Guest; local?: boolean }) {
  const { required, help } = guests[platform];
  const primary = platform === "vb" && !local ? { ...required, bridge: "Host network adapter" } : required;
  const optional = Object.entries(fields).filter(([name]) => !(name in primary) && name !== "image");
  return (
    <>
      {Object.entries(primary).map(([name, placeholder]) => (
        <Field key={name} name={name} required label={fields[name as GuestField]} placeholder={placeholder} />
      ))}
      <small>{help}</small>
      <details className="box-advanced">
        <summary>Advanced settings</summary>
        {optional.map(([name, label]) => <Field key={name} name={name} label={label} />)}
      </details>
    </>
  );
}

export function readHost(form: FormData, platform: Platform): NewHost {
  const value = (key: string) => textIn(form, key).trim();
  const host = { name: value("name"), address: value("address") };
  if (platform === "docker") return host;
  const settings = Object.fromEntries(Object.keys(fields).filter(value).map((key) => [key, value(key)]));
  for (const name of Object.keys(guests[platform].required)) {
    if (!settings[name]) throw new Error(`Enter the ${fields[name as GuestField].toLowerCase()}.`);
  }
  const token = value("token");
  return { ...host, platform, settings, ...(token && { token }) };
}

export function openAttachLocal({ platform, address }: Pick<Detection, "platform" | "address">) {
  const docker = platform === "docker";
  openDialog({
    className: "dialog-small dialog-boxes",
    title: `Use ${platforms[platform]} on this computer`,
    body: (
      <SubmitForm troubleClass="boxes-trouble" confirm="Attach" busyLabel="Checking" submit={(form) => change((boxes) => boxes.attach(readHost(form, platform)))}>
        <p>This PC must stay awake for bots to use its computers.</p>
        <NameField placeholder="this-computer" defaultValue={docker ? "this-computer" : `local-${platform}`} />
        {docker ? <Field label="Docker socket" name="address" defaultValue={address} required /> : (
          <><input type="hidden" name="address" value="local" /><GuestFields platform={platform} local /></>
        )}
      </SubmitForm>
    ),
  });
}

export function AddHost({ flow }: { flow: Flow }) {
  const [platform, setPlatform] = useState<Platform>("pve");
  const [checked, setChecked] = useState<NewHost | null>(null);
  const example = addressExamples[platform];
  const ssh = example.startsWith("ssh:");
  const check = async (form: FormData) => {
    const host = readHost(form, platform);
    if (flow.data.hosts.some(({ name }) => name === host.name)) throw new Error("Choose a unique host name.");
    await client.check(host);
    setChecked(host);
  };
  return (
    <>
      <div hidden={!!checked}>
        <Step flow={flow} submit={check} confirm="Check connection" busyLabel="Checking connection">
          <Heading title="Add host" note="Connect to a computer on your network or a remote server." />
          <div className="box-panel">
            <label className="field"><span>Platform</span>
              <select name="platform" value={platform} onChange={(event) => setPlatform(event.target.value as Platform)}>
                {Object.entries(platforms).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <NameField placeholder="homelab" />
            <div key={platform} className="box-host-fields">
              <Field label={ssh ? "SSH address" : "Server address"} name="address" placeholder={example}
                pattern={ssh ? "ssh://[^@:/\\s]+@[^/\\s?#]+" : "https://[^/@\\s?#]+/?"} title={`Enter an address like ${example}`} required />
              {!ssh && <Field type="password" name="token" required label={platform === "nas" ? "API key" : platform === "vs" ? "Password" : "API token"}
                placeholder={platform === "pve" ? "user@realm!id=secret" : ""} />}
              {platform !== "docker" && <GuestFields platform={platform} />}
            </div>
          </div>
          <Tip>{ssh && "Skydocked connects with your SSH key. "}{platform === "docker" && <>Run <code>scripts/proxmox-box-host.sh</code> on a Debian 13 VM first. </>}Checking the connection won’t create a computer.</Tip>
        </Step>
      </div>
      {checked && (
        <Step flow={{ ...flow, back: () => setChecked(null) }} backLabel="Back" confirm="Save host" busyLabel="Saving host" submit={async () => {
          await change((boxes) => boxes.attach(checked));
          flow.home(`${checked.name} added.`, checked.name);
        }}>
          <Heading title="Host connected" />
          <div className="box-panel">
            <div className="box-machine"><Machine local={false} /><div><h3>{checked.name}</h3><small>{platforms[platform]}</small></div></div>
            <Fact label="Address">{checked.address}</Fact>
            {checked.settings && <Fact label="Guest image">{checked.settings.image}</Fact>}
          </div>
        </Step>
      )}
    </>
  );
}
