import type { Connector } from "../../core/connectors/types";
import { toast } from "../../ui/overlay-state";
import { Row, Section } from "../dialogs/setting-rows";
import { changeOrTell, titleFor } from "./state";
import { badgeOf, clockOf } from "./words";

export const reconnect = (name: string) =>
  changeOrTell(async (client) => {
    const connector = await client.reconnect(name);
    toast(`Checking ${titleFor(name)} again`);
    return connector;
  });

export const HealthBadge = ({ connector }: { connector: Connector }) => (
  <span className="connector-badge" data-health={connector.status}>
    {badgeOf(connector)}
  </span>
);

export const ReconnectButton = ({ name }: { name: string }) => (
  <button className="pill is-quiet" data-reconnect={name} onClick={() => reconnect(name)}>
    Reconnect
  </button>
);

const lastCheckOf = ({ status, health: { checkedAt, latencyMs } }: Connector) => {
  if (checkedAt === null) return "Not checked yet";
  const result = status === "connected" && latencyMs !== null ? `Answered in ${latencyMs} ms` : "No answer";
  return `${result}, at ${clockOf(checkedAt)}`;
};

export function HealthSection({ connector }: { connector: Connector }) {
  const { name, health } = connector;
  return (
    <>
      <Section title="Health">
        <Row label="Last check" note={lastCheckOf(connector)}>
          <button className="pill is-quiet" data-action="check" onClick={() => changeOrTell((client) => client.check(name))}>
            Check now
          </button>
        </Row>
      </Section>
      {health.toolErrors.length > 0 && (
        <Section title="Recent tool errors">
          {health.toolErrors.map(({ at, tool, message }, index) => (
            <Row key={`${at}-${index}`} label={tool} note={message}>
              <span className="fact">{clockOf(at)}</span>
            </Row>
          ))}
        </Section>
      )}
    </>
  );
}
