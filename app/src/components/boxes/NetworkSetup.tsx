import type { BoxNetwork } from "../../core/boxes/types";
import { copyText } from "../../ui/actions";
import { Tip } from "./Steps";

const COMMANDS = [
  { does: "Sign in with your Skydocked account", command: "agentctl home login <service address> <email>" },
  { does: "Allow each host, with its port", command: "agentctl home network allow 192.168.1.5:8006" },
  { does: "Connect, and keep this running", command: "agentctl home network run" },
];

const Copy = ({ text, what }: { text: string; what: string }) => (
  <button type="button" className="pill is-quiet" aria-label={`Copy ${what}`} onClick={() => void copyText(text, `Copied ${what}`)}>Copy</button>
);

/** Only a computer in the network of the owner can open it to Home, so this page tells how and cannot do it. */
export function NetworkSetup({ network, hasHosts }: { network: BoxNetwork; hasHosts: boolean }) {
  const steps = (
    <ol className="box-steps">
      <li><span>Choose a Linux computer on your network that stays on, and install Skydocked there</span></li>
      {COMMANDS.map(({ does, command }) => (
        <li key={command}><span>{does}</span><div className="box-line"><code className="box-grow">{command}</code><Copy text={command} what="the command" /></div></li>
      ))}
    </ol>
  );
  return (
    <section className="box-platforms box-network" data-network={network.connected ? "connected" : "offline"}>
      <div className="box-line">
        <span className="box-grow" role="status">{network.connected ? "Home is connected to your network"
          : hasHosts ? "Home lost the connection to your network" : "Connect Home to your network"}</span>
      </div>
      {network.connected ? <p>Home can reach only the hosts that you allowed there. Choose Add host to use one.</p>
        : hasHosts ? <p>Check that the computer that runs <code>agentctl home network run</code> is on. Your hosts come back when it connects.</p>
        : <p>Skydocked Home runs in the cloud, so it cannot see your network. A computer there connects out to Home and decides which hosts Home may reach.</p>}
      {network.connected || hasHosts ? <details className="box-advanced"><summary>Setup steps</summary>{steps}</details> : steps}
      <details className="box-advanced">
        <summary>SSH key for Hyper-V, VirtualBox and Docker</summary>
        <p>Add this key to the user that Home signs in as on that host.</p>
        <div className="box-line"><code className="box-grow box-key">{network.sshKey}</code><Copy text={network.sshKey} what="the SSH key" /></div>
      </details>
      {!network.connected && !hasHosts && <Tip>This page updates by itself when the computer connects.</Tip>}
    </section>
  );
}
