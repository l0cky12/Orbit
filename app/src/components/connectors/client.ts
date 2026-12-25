import type { CliLogin, CliProgram, Connector, ConnectorChange, NewConnector, Overview } from "../../core/connectors/types";
import { isNative, shell } from "../../native/bridge";
import { agentdClient } from "./agentd";
import { sampleClient } from "./sample";

export interface ConnectorsClient {
  overview(): Promise<Overview>;
  cliLogin(program: CliProgram): Promise<CliLogin>;
  add(connector: NewConnector): Promise<Connector>;
  update(name: string, change: ConnectorChange): Promise<Connector>;
  reconnect(name: string): Promise<Connector>;
  check(name: string): Promise<Connector>;
  remove(name: string): Promise<void>;
  startLogin(name: string): Promise<Connector>;
  finishLogin(name: string, callbackUrl: string): Promise<Connector>;
  cancelLogin(name: string): Promise<Connector>;
}

export const isSimulated = !isNative && !new URLSearchParams(location.search).has("agentd");

const desktopClient: ConnectorsClient = {
  overview: shell.connectorOverview,
  cliLogin: shell.connectorCliLogin,
  add: shell.addConnector,
  update: shell.updateConnector,
  reconnect: shell.reconnectConnector,
  check: shell.checkConnector,
  remove: shell.removeConnector,
  startLogin: shell.startConnectorLogin,
  finishLogin: shell.finishConnectorLogin,
  cancelLogin: shell.cancelConnectorLogin,
};

function chooseClient(): ConnectorsClient {
  if (isNative) return desktopClient;
  return isSimulated ? sampleClient() : agentdClient();
}

export const client = chooseClient();
