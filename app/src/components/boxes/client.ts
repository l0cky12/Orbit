import type { BoxConnection, BoxHost, NewHost } from "../../core/boxes/types";
import { isNative, shell } from "../../native/bridge";
import { agentdClient } from "./agentd";
import { sampleClient } from "./sample";

export interface BoxesClient {
  overview(): Promise<readonly BoxHost[]>;
  attach(host: NewHost): Promise<void>;
  detach(host: string): Promise<void>;
  create(host: string, box: string): Promise<void>;
  start(host: string, box: string): Promise<void>;
  stop(host: string, box: string): Promise<void>;
  destroy(host: string, box: string): Promise<void>;
  connect(host: string, box: string): Promise<BoxConnection>;
}

export const isSimulated = !isNative && !new URLSearchParams(location.search).has("agentd");

const desktopClient: BoxesClient = {
  overview: shell.boxOverview,
  attach: shell.attachBoxHost,
  detach: shell.detachBoxHost,
  create: shell.createBox,
  start: shell.startBox,
  stop: shell.stopBox,
  destroy: shell.destroyBox,
  connect: shell.connectBox,
};

function chooseClient(): BoxesClient {
  if (isNative) return desktopClient;
  return isSimulated ? sampleClient() : agentdClient();
}

export const client = chooseClient();
