import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/styles/tokens.css";
import "../src/styles/base.css";
import "../src/styles/overlays.css";
import "../src/components/connectors/connectors.css";
import "../src/components/connectors/marketplace.css";
import { AppSearch } from "../src/components/connectors/AppSearch";
import { Icon } from "../src/components/Icon";

const demo = ["Meeting notes", "Weekly report"];
const worst = [
  "InternationalOperationsQuarterlyComplianceAndIncidentResponsePlaybook",
  "J", "王秀英的会议纪要", "👩🏽‍💻 Déploiement", "تقرير العمليات", "Meeting notes", "Meeting notes", "Årsrapport",
];
const fixtures: Record<string, string[]> = {
  "Demo data": demo, "Worst case": worst, Empty: [], One: ["Meeting notes"],
  "1,000 rows": Array.from({ length: 1000 }, (_, i) => `Operations report ${i + 1}`),
};

function Fixture() {
  const params = new URLSearchParams(location.search);
  const requested = params.get("data") || "";
  const [mode, setMode] = useState(Object.hasOwn(fixtures, requested) ? requested : "Demo data");
  const [query, setQuery] = useState("");
  const [selected, select] = useState("");
  const items = fixtures[mode]!.map((label, i) => ({
    key: String(i), label, icon: <i className="app-tile"><Icon name="page" /></i>,
    ...(mode === "Worst case" && i % 2 === 0 ? { hint: "northwind-international/operations-automation-catalog" } : {}),
    open: () => select(label),
  }));
  return <>
    <div className="dialog dialog-apps" style={{ right: 0 }}>
      <div className="apps-market">
        <div className="apps-tools"><AppSearch query={query} setQuery={setQuery} items={items} /></div>
        <output>{selected}</output>
      </div>
    </div>
    <nav style={{ position: "fixed", bottom: 8, width: "100%", textAlign: "center" }}>
      {Object.keys(fixtures).map(name => <button key={name} style={{ padding: 6, borderRadius: 12, background: mode === name ? "var(--menu-hover)" : "var(--menu)" }}
        onClick={() => {
          setMode(name);
          params.set("data", name);
          history.replaceState(null, "", "?" + params);
          const input = document.querySelector("input");
          input?.focus();
          input?.click();
        }}>{name}</button>)}
    </nav>
  </>;
}
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") || "dark";
createRoot(document.getElementById("root")!).render(<Fixture />);
