import { useId } from "react";
import { SHORTCUT_PATHS } from "../../../core/triggers/filter";
import { GITHUB_TOPICS, OPS, SIGNINGS, type EventSource } from "../../../core/triggers/types";
import { opLabels, signingLabels, topicLabels } from "../../../core/triggers/words";
import { Icon } from "../../Icon";
import { Field } from "../../dialogs/form";
import { openSettings } from "../../dialogs/settings";
import type { useGmailAccounts } from "./accounts";
import { emptyCondition, isOp, MAX_CONDITIONS, MAX_COOLDOWN_SECONDS, MAX_RUNS_PER_HOUR, type EventDraft } from "./event-draft";

const SOURCES: readonly (readonly [EventSource["kind"], string])[] = [
  ["webhook", "Webhook"],
  ["github", "GitHub"],
  ["gmail", "Gmail"],
];

interface EventBuilderProps {
  draft: EventDraft;
  accounts: ReturnType<typeof useGmailAccounts>;
  onChange: (draft: EventDraft) => void;
}

export function EventBuilder({ draft, accounts, onChange }: EventBuilderProps) {
  const id = useId();
  const change = (patch: Partial<EventDraft>) => onChange({ ...draft, ...patch });
  const { source, signing, repository, topics, filter, account } = draft;
  return (
    <>
      <div className="field">
        <span id={`${id}-source`}>Event source</span>
        <div className="schedule-repeat" role="radiogroup" aria-labelledby={`${id}-source`}>
          {SOURCES.map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="source" value={value} checked={value === source} onChange={() => change({ source: value })} />
              {label}
            </label>
          ))}
        </div>
      </div>
      {source === "webhook" && (
        <div className="field event-source">
          <span id={`${id}-signing`}>Signed with</span>
          <div className="schedule-repeat" role="radiogroup" aria-labelledby={`${id}-signing`}>
            {SIGNINGS.map((value) => (
              <label key={value}>
                <input type="radio" name="signing" value={value} checked={value === signing} onChange={() => change({ signing: value })} />
                {signingLabels[value]}
              </label>
            ))}
          </div>
          <p className="fine">Most services send Standard Webhooks. Choose GitHub for a webhook that you add in the settings of a GitHub repository. Orbit makes the address and the secret after you save.</p>
        </div>
      )}
      {source === "github" && (
        <div className="event-source">
          <Field label="Repository" name="repository" placeholder="owner/name" value={repository} onChange={(event) => change({ repository: event.target.value })} />
          <div className="field">
            <span id={`${id}-topics`}>Activity</span>
            <div className="schedule-days event-topics" role="group" aria-labelledby={`${id}-topics`}>
              {GITHUB_TOPICS.map((topic) => (
                <label key={topic}>
                  <input
                    type="checkbox" name="topic" value={topic} checked={topics.includes(topic)}
                    onChange={(event) => change({ topics: event.target.checked ? [...topics, topic] : topics.filter((each) => each !== topic) })}
                  />
                  {topicLabels[topic]}
                </label>
              ))}
            </div>
          </div>
          <p className="fine">Orbit looks at the repository about once a minute with the sign-in of the gh program on this computer.</p>
        </div>
      )}
      {source === "gmail" && (
        <div className="event-source event-account">
          {accounts.length === 0 ? (
            <>
              <p role="status">No Gmail account is connected yet. Connect one in Settings, under Connectors.</p>
              <button type="button" className="pill is-quiet" data-action="open-connectors" onClick={() => openSettings("connectors")}>
                Open Connectors
              </button>
            </>
          ) : (
            <label className="field">
              <span>Gmail account</span>
              <select name="account" value={account} onChange={(event) => change({ account: event.target.value })}>
                {!accounts.some(({ id: value }) => value === account) && <option value={account}>An account that is no longer connected</option>}
                {accounts.map(({ id: value, email, problem }) => (
                  <option key={value} value={value}>{problem ? `${email} (sign-in ended)` : email}</option>
                ))}
              </select>
            </label>
          )}
          <p className="fine">Orbit looks for new mail about once a minute.</p>
        </div>
      )}
      <fieldset className="event-filter">
        <legend>Only start when every condition holds</legend>
        {filter.length === 0 && <p className="fine">No conditions, so every event starts a run.</p>}
        <ul>
          {filter.map((condition, index) => {
            const label = `Condition ${index + 1}`;
            const edit = (patch: Partial<typeof condition>) => change({ filter: filter.map((each) => (each === condition ? { ...each, ...patch } : each)) });
            return (
              <li key={condition.key} className="event-condition" data-condition={index}>
                <input
                  name="path" list={`${id}-paths`} aria-label={`${label}, field`} placeholder="branch or $.data.name" autoComplete="off"
                  value={condition.path} onChange={(event) => edit({ path: event.target.value })}
                />
                <select aria-label={`${label}, test`} value={condition.op} onChange={(event) => isOp(event.target.value) && edit({ op: event.target.value })}>
                  {OPS.map((op) => <option key={op} value={op}>{opLabels[op]}</option>)}
                </select>
                <input
                  name="value" aria-label={`${label}, value`} placeholder="main" autoComplete="off"
                  value={condition.value} onChange={(event) => edit({ value: event.target.value })}
                />
                <button
                  type="button" className="round" data-action="remove-condition" aria-label={`Remove ${label.toLowerCase()}`}
                  onClick={() => change({ filter: filter.filter((each) => each !== condition) })}
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            );
          })}
        </ul>
        <datalist id={`${id}-paths`}>
          {SHORTCUT_PATHS.map((path) => <option key={path} value={path} />)}
        </datalist>
        <button
          type="button" className="pill is-quiet" data-action="add-condition" disabled={filter.length >= MAX_CONDITIONS}
          onClick={() => change({ filter: [...filter, emptyCondition()] })}
        >
          Add condition
        </button>
      </fieldset>
      <div className="event-limits">
        <Field
          label="Cooldown in seconds" name="cooldown" type="number" min={0} max={MAX_COOLDOWN_SECONDS} inputMode="numeric"
          value={draft.cooldown} onChange={(event) => change({ cooldown: event.target.value })}
        />
        <Field
          label="Most runs an hour" name="perHour" type="number" min={1} max={MAX_RUNS_PER_HOUR} inputMode="numeric"
          value={draft.perHour} onChange={(event) => change({ perHour: event.target.value })}
        />
      </div>
      <p className="fine">A cooldown of 0 starts a run for every event that matches, up to the limit an hour.</p>
    </>
  );
}
