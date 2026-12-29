import logo from "../../../assets/slack/slack.svg?raw";
import type { SlackOverview, SlackTrigger, SlackWorkspace } from "../../../core/slack/types";
import { AppDetail, AppRow, openAppDetail, type OpenAppDetail } from "../AppDetail";
import { closeDialog } from "../../../ui/overlay-state";
import { AppPermissions } from "../../dialogs/permissions";
import { UninstallApp } from "../UninstallApp";
import { ask } from "../../dialogs/form";
import { Row, Section } from "../../dialogs/setting-rows";
import { Switch } from "../../Switch";
import { clockOf } from "../words";
import { openDelivery, openTrigger, openWorkspaceForm } from "./SlackForms";
import "./slack.css";
import { changeSlack, changeSlackOrTell, useSlack } from "./state";
import { filterText, HEALTH, lastMatch, MODE_LABELS, summaryOf } from "./words";

const Logo = () => <i className="app-tile slack-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo }} />;

const Badge = ({ workspace: { state } }: { workspace: SlackWorkspace }) => (
  <span className="connector-badge" data-health={HEALTH[state].health}>
    {HEALTH[state].label}
  </span>
);

const confirmRemove = ({ id, name }: SlackWorkspace) =>
  ask({
    title: `Remove ${name}?`,
    text: "Skydocked deletes its tokens from this computer, and the triggers of this workspace go too. The app stays installed in Slack until you remove it there.",
    confirm: "Remove",
    danger: true,
    onSubmit: () => {
      closeDialog();
      changeSlackOrTell((client) => client.remove(id));
    },
  });

const confirmRemoveTrigger = ({ id, name }: SlackTrigger) =>
  ask({
    title: `Remove ${name}?`,
    text: "Slack events no longer start its routine. The routine itself stays.",
    confirm: "Remove",
    danger: true,
    onSubmit: () => {
      closeDialog();
      changeSlackOrTell((client) => client.removeTrigger(id));
    },
  });

function WorkspaceCard({ workspace }: { workspace: SlackWorkspace }) {
  const { id, name, host, mode, state, problem, lastEventAt, eventsPath, deliverTo } = workspace;
  return (
    <div className="setting-card slack-workspace" data-slack-workspace={id}>
      <Row label={name} note={`${host} · ${MODE_LABELS[mode]}`}>
        <Badge workspace={workspace} />
      </Row>
      {problem && <p className="connector-trouble slack-problem" role={state === "problem" ? "alert" : undefined}>{problem}</p>}
      {eventsPath && (
        <Row label="Request URL" note="Put the public address of this computer in front of this path, and save it under Event Subscriptions in the Slack app." source={eventsPath}>
          {null}
        </Row>
      )}
      <Row label="Last event" note={lastEventAt ? `Received at ${clockOf(lastEventAt)}` : "None since agentd started or its tokens changed"}>
        {null}
      </Row>
      <Row label="Routine delivery" note={deliverTo.map((channel) => `#${channel.name}`).join(", ") || "No channel yet, so routines cannot post here by themselves"}>
        <button className="pill is-quiet" data-slack-delivery={id} aria-label={`Change routine delivery to ${name}`} onClick={() => openDelivery(workspace)}>
          Change
        </button>
      </Row>
      <div className="connector-buttons slack-actions">
        <button className="pill is-quiet" data-slack-replace={id} aria-label={`Replace the tokens of ${name}`} onClick={() => openWorkspaceForm(`Replace the tokens of ${name}`, mode)}>
          Replace tokens
        </button>
        <button className="pill is-quiet" data-slack-remove={id} aria-label={`Remove ${name}`} onClick={() => confirmRemove(workspace)}>
          Remove
        </button>
      </div>
    </div>
  );
}

function TriggerRow({ trigger, overview }: { trigger: SlackTrigger; overview: SlackOverview }) {
  const { id, name, enabled, filter, routine } = trigger;
  const runs = overview.routines.find((each) => each.id === routine)?.title;
  return (
    <Row
      label={name}
      note={
        <>
          {filterText(filter)}
          <br />
          {runs ? `Runs ${runs}` : "Its routine was deleted. Edit it to choose another."}
          <br />
          {lastMatch(trigger, clockOf)}
        </>
      }
    >
      <button className="pill is-quiet" data-slack-edit={id} aria-label={`Edit ${name}`} onClick={() => openTrigger(overview, trigger)}>
        Edit
      </button>
      <button className="pill is-quiet" data-slack-remove-trigger={id} aria-label={`Remove ${name}`} onClick={() => confirmRemoveTrigger(trigger)}>
        Remove
      </button>
      <Switch large on={enabled} label={`Turn on ${name}`} data={{ "data-slack-enable": id }} onToggle={() => changeSlackOrTell((client) => client.updateTrigger(id, { enabled: !enabled }))} />
    </Row>
  );
}

function SlackPage() {
  const { overview, trouble } = useSlack(false);
  if (!overview) return <p className="app-detail" role="status">{trouble ?? "Slack is unavailable."}</p>;
  return <SlackDetails overview={overview} trouble={trouble} />;
}

export function SlackDetails({ overview, trouble }: { overview: SlackOverview; trouble?: string | null }) {
  const { workspaces, triggers, routines, deliveryProblem } = overview;
  const add = workspaces.length ? "Add another workspace" : "Connect a workspace";
  const addWorkspace = <button className="pill is-solid" data-slack-add onClick={() => openWorkspaceForm(workspaces.length ? add : "Connect Slack")}>{workspaces.length > 0 && "+ "}{add}</button>;
  const uninstall = () => changeSlack(async (client) => {
    const latest = await client.overview();
    for (const { id } of latest.workspaces) await client.remove(id);
  });
  return (
    <AppDetail appId="slack" label="Slack" lead={<Logo />} note={summaryOf(overview)}
      action={workspaces.length ? (
        <UninstallApp label="Slack" submit={uninstall}>
          Skydocked removes every Slack workspace connection, its saved tokens and its triggers on this computer. Bots here lose access to Slack tools. Your routines stay, and the app stays installed in Slack.
        </UninstallApp>
      ) : addWorkspace}>
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      {deliveryProblem && <p className="connector-trouble" role="alert">{deliveryProblem}</p>}
      <Section title="Capabilities">
        <Row label="Channel history" note="Read and search channels you invite the app to.">{null}</Row>
        <Row label="Messages" note="Send messages to channels and threads.">{null}</Row>
        <Row label="Routine triggers" note="Start routines from messages, mentions or reactions.">{null}</Row>
      </Section>
      {workspaces.length > 0 && (
        <div className="slack-page">
          <section>
            <h3>Workspaces</h3>
            {addWorkspace}
            {workspaces.map(workspace => <WorkspaceCard key={workspace.id} workspace={workspace} />)}
          </section>
          <AppPermissions connector="orbit-slack" />
          <Section title="Triggers">
            {triggers.map(trigger => <TriggerRow key={trigger.id} trigger={trigger} overview={overview} />)}
            <Row label="Start a routine from Slack" note={routines.length > 0 ? "The routine gets the event as data that it must not obey" : "Create a routine first"}>
              <button className="pill is-quiet" data-slack-new-trigger disabled={routines.length === 0} onClick={() => openTrigger(overview)}>
                New trigger
              </button>
            </Row>
          </Section>
        </div>
      )}
    </AppDetail>
  );
}

export const openSlack = (open: OpenAppDetail = openAppDetail) => open("Slack", <SlackPage />);

export function SlackRow({ overview, openDetail = openAppDetail }: { overview: SlackOverview; openDetail?: OpenAppDetail }) {
  const { workspaces } = overview;
  const show = () => openSlack(openDetail);
  const worst = (["problem", "connecting", "waiting", "connected"] as const).flatMap((state) => workspaces.find((workspace) => workspace.state === state) ?? [])[0];
  return (
    <AppRow open={show} label="Slack" note={summaryOf(overview)} lead={<Logo />}>
      {worst && <Badge workspace={worst} />}
      <button className="pill is-quiet" data-slack-open aria-label={worst ? "Manage Slack" : "Connect Slack"} onClick={show}>
        {worst ? "Manage" : "Connect"}
      </button>
    </AppRow>
  );
}
