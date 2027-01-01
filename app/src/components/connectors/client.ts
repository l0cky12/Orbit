import type { CliLogin, CliProgram, Connector, ConnectorChange, NewConnector, Overview } from "../../core/connectors/types";
import { selectClient, shell } from "../../native/bridge";
import { throughHome } from "../../native/home-apps";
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
  /**
   * Without an account, a Tailscale sign-in adds one. With an account, it signs that one in again.
   * A cancel that names the same attempt also stops a start that reaches agentd after it.
   */
  startLogin(name: string, attempt?: string, account?: string): Promise<Connector>;
  finishLogin(name: string, callbackUrl: string): Promise<Connector>;
  cancelLogin(name: string, attempt?: string): Promise<Connector>;
  removeAccount(name: string, account: string): Promise<Connector>;
}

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
  removeAccount: shell.removeConnectorAccount,
};

export const client = throughHome(selectClient<ConnectorsClient>(desktopClient, sampleClient, agentdClient));
