import { Switch } from "../Switch";
import type { Connector } from "./client";
import { changeOrTell } from "./state";

export const EnableSwitch = ({ connector: { name, enabled } }: { connector: Connector }) => (
  <Switch large on={enabled} label={`Use ${name}`} data={{ "data-enable": name }} onToggle={() => changeOrTell((client) => client.update(name, { enabled: !enabled }))} />
);
