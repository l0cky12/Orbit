import type { BoxConnection, BoxHost, NewHost } from "../../core/boxes/types";
import { selectClient, shell } from "../../native/bridge";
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

export const client = selectClient<BoxesClient>(desktopClient, sampleClient, agentdClient);
