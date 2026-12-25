import { useEffect, useState } from "react";
import { fileTime } from "../../core/export";
import { isNative, shell, troubleOf, type HistoryFormat, type ToolRule, type ToolRuleChoice } from "../../native/bridge";
import { saveFile } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { Row, Section, ToggleRow } from "./setting-rows";
import { agentdRules, noteOf, RULE_CHOICES, ruleAfterPick, sampleRules, type RulesClient } from "./tool-rules";

const isSimulated = !isNative && !new URLSearchParams(location.search).has("agentd");

const client: RulesClient = isNative
  ? { list: shell.listToolRules, set: shell.setToolRule, exportHistory: shell.exportApprovals }
  : isSimulated
    ? sampleRules()
    : agentdRules();

function RuleRow({ tool, busy, onPick }: { tool: ToolRule; busy: boolean; onPick: (tool: ToolRule, picked: ToolRuleChoice) => void }) {
  const current = tool.rule ?? tool.default;
  return (
    <div className="setting-row" data-tool={tool.name}>
      <span>
        <b className="rule-tool">{tool.name}</b>
        <small>{noteOf(tool)}</small>
      </span>
      <div className="rule-choice" role="radiogroup" aria-label={`Rule for ${tool.name}`}>
        {RULE_CHOICES.map(([value, label]) => (
          <label key={value} data-rule={value}>
            <input
              type="radio" name={`rule-${tool.name}`} value={value} checked={value === current}
              disabled={busy || (value === "allow" && tool.allowRefused !== null)}
              onChange={() => onPick(tool, value)}
            />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}

async function exportHistory(format: HistoryFormat) {
  try {
    const text = await client.exportHistory(format);
    saveFile({ name: `orbit-approvals-${fileTime(new Date())}.${format}`, type: format === "csv" ? "text/csv" : "application/json", text });
  } catch (error) {
    toast(troubleOf(error));
  }
}

export function Permissions() {
  const [tools, setTools] = useState<readonly ToolRule[] | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    client.list().then(
      (listed) => {
        setTools(listed);
        setTrouble(null);
      },
      (error: unknown) => setTrouble(troubleOf(error)),
    );
  useEffect(() => void load(), []);
  const pick = async (tool: ToolRule, picked: ToolRuleChoice) => {
    setBusy(true);
    await client.set(tool.name, ruleAfterPick(tool, picked)).catch((error: unknown) => toast(troubleOf(error)));
    await load();
    setBusy(false);
  };

  return (
    <div className="permissions">
      <section>
        <h3>Tool rules</h3>
        <p className="rules-intro">
          Allow runs a tool without asking. Ask shows an approval card. Deny never runs it. A call that uses a secret always asks, unless its tool is denied.
          {isSimulated && " Simulated here, so nothing is saved."}
        </p>
        {trouble && <p className="rules-trouble" role="alert">{trouble}</p>}
        {tools && (
          <div className="setting-card">
            {tools.map((tool) => (
              <RuleRow key={tool.name} tool={tool} busy={busy} onPick={(chosen, picked) => void pick(chosen, picked)} />
            ))}
          </div>
        )}
      </section>
      <Section title="Approval history">
        <Row label="Export every decision" note="Time, conversation, tool, the decision and whether you or a rule made it. Secrets are left out.">
          <button className="pill is-quiet" data-action="export-approvals-csv" onClick={() => void exportHistory("csv")}>
            CSV
          </button>
          <button className="pill is-quiet" data-action="export-approvals-json" onClick={() => void exportHistory("json")}>
            JSON
          </button>
        </Row>
      </Section>
      <Section title="Without asking, Bots may">
        <ToggleRow label="Read connected apps" name="reads" />
        <ToggleRow label="Write to connected apps" name="writes" note="Off means every write shows an approval card" />
      </Section>
    </div>
  );
}
