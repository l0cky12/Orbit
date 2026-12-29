import { useEffect, useRef } from "react";
import { packEntries } from "../../core/skills/packs";
import { market, useMarket } from "../../ui/skills";
import { openConnector } from "../connectors/ConnectorDialog";
import { openPreset } from "../connectors/ConnectorForm";
import { useOverview } from "../connectors/state";
import { oauthOf } from "../connectors/words";

export function CatalogStatus() {
  const { loading, market: { problems }, trouble } = useMarket();
  const github = useOverview();
  const connected = github?.connectors.find(({ preset }) => preset === "github");
  const preset = github?.presets.find(({ id }) => id === "github");
  if (loading) return <p className="catalog-status" role="status">Checking catalogs…</p>;
  if (!trouble && !problems.length) return null;
  return (
    <div className="catalog-status">
      <div role="status">
        {trouble && <p>{trouble}</p>}
        {problems.map(({ repository, message }) => <p key={repository}>{repository} · {message}</p>)}
      </div>
      {problems.length > 0 && (connected || preset) && (
        <button onClick={() => connected ? openConnector(connected.name) : preset && openPreset(preset)}>
          {connected ? "Manage GitHub" : "Connect GitHub"}
        </button>
      )}
      <button onClick={() => void market.refresh()}>Retry</button>
    </div>
  );
}

function useCatalogRefresh() {
  const overview = useOverview();
  const github = overview?.connectors.find(({ preset, enabled }) => preset === "github" && enabled);
  const auth = github && oauthOf(github.server);
  const connection = overview && JSON.stringify([github?.name, github?.status, auth?.signedIn, auth?.account, auth?.installations]);
  const previous = useRef(connection);
  useEffect(() => { void market.refresh(true); }, []);
  useEffect(() => {
    const prior = previous.current;
    previous.current = connection;
    if (prior && connection && prior !== connection && github?.status !== "connecting") void market.refresh(true);
  }, [connection, github?.status]);
}

export function useCatalog() {
  useCatalogRefresh();
  const { market: data, loading } = useMarket();
  return { packs: packEntries(data), loading };
}
