import type { Connector } from "../../core/connectors/types";
import { Switch } from "../Switch";
import { changeOrTell } from "./state";

export const EnableSwitch = ({ connector: { name, enabled } }: { connector: Connector }) => (
  <Switch large on={enabled} label={`Use ${name}`} data={{ "data-enable": name }} onToggle={() => changeOrTell((client) => client.update(name, { enabled: !enabled }))} />
);
