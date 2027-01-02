import type { BoxConnection, BoxHost, BoxNetwork, Detection, NewHost, Placement, ReviewedTarget } from "../../core/boxes/types";
import { selectClient, shell } from "../../native/bridge";
import { agentdClient } from "./agentd";
import { sampleClient } from "./sample";

export interface BoxesClient {
  overview(): Promise<readonly BoxHost[]>;
  discovery(): Promise<readonly Detection[]>;
  /** Null unless Home runs in the cloud. */
  network(): Promise<BoxNetwork | null>;
  placement(): Promise<Placement>;
  /** Without a target, Bots that follow the default work directly on this PC. */
  setDefault(target: ReviewedTarget | null): Promise<void>;
  /** Without a target, the Bot follows the default. */
  assign(bot: string, target: ReviewedTarget | null): Promise<void>;
  screen(bot: string): Promise<BoxConnection>;
  /** Reaches the host and saves nothing. Resolves to the fingerprint of a certificate that the user has to trust first. */
  check(host: NewHost): Promise<string | null>;
  attach(host: NewHost): Promise<void>;
  detach(host: string): Promise<void>;
  /** Resolves when setup begins. The overview then shows how it goes. */
  provision(host: string, box: string, bot: string | null, isPrivate: boolean): Promise<void>;
  start(host: string, box: string): Promise<void>;
  stop(host: string, box: string): Promise<void>;
  destroy(host: string, box: string, instanceId: string): Promise<void>;
  connect(host: string, box: string): Promise<BoxConnection>;
}

const desktopClient: BoxesClient = {
  overview: shell.boxOverview,
  discovery: shell.discoverBoxHosts,
  network: shell.boxNetwork,
  placement: shell.boxPlacement,
  setDefault: shell.setDefaultBox,
  assign: shell.assignBox,
  screen: shell.connectBotScreen,
  check: shell.checkBoxHost,
  attach: shell.attachBoxHost,
  detach: shell.detachBoxHost,
  provision: shell.provisionBox,
  start: shell.startBox,
  stop: shell.stopBox,
  destroy: shell.destroyBox,
  connect: shell.connectBox,
};

export const client = selectClient<BoxesClient>(desktopClient, sampleClient, agentdClient);
