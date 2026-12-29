import { useState } from "react";
import type { Target } from "../../core/boxes/types";
import type { Bot } from "../../core/types";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { BotPicker, ReviewComputer, useComputerDraft } from "./Computer";
import { BoxIcon } from "./Machine";
import { labelOf, same } from "./placement";
import { change } from "./state";
import { Back, Fact, Heading, Option, Step, Tip, type Flow } from "./Steps";

const names = (bots: readonly Bot[]) => new Intl.ListFormat("en").format(bots.map((bot) => bot.name));

export function Tag({ label }: { label: "Private" | "Default" | "Shared" }) {
  return <span className="box-tag" data-access={label}>{label === "Private" && <BoxIcon name="lock" />}{label}</span>;
}

export function Roster({ flow, edit }: { flow: Flow; edit: (id: string) => void }) {
  const { data } = flow;
  return (
    <>
      <div className="box-bar"><Back back={flow.back} /></div>
      <Heading title="Bot assignments" note="Select a bot to change where it runs." />
      {data.bots.length ? (
        <div className="box-group">
          {data.bots.map((bot) => {
            const target = data.assigned(bot.id);
            return (
              <button key={bot.id} className="box-member" data-bot={bot.id} onClick={() => edit(bot.id)}>
                <Avatar bot={bot} size="34px" />
                <span className="box-grow"><b>{bot.name}</b><small>{labelOf(data.current(bot.id))}</small></span>
                <Tag label={!target ? "Default" : data.owner(target) ? "Private" : "Shared"} />
                <Icon name="chevronRight" size={15} />
              </button>
            );
          })}
        </div>
      ) : <Tip>Create a bot to assign it to a computer.</Tip>}
      <Tip>Bots set to Default follow your default computer. Bots assigned by name stay on that computer.</Tip>
    </>
  );
}

export function ChangeDefault({ flow, target }: { flow: Flow; target: Target | null }) {
  const { data } = flow;
  const save = async () => {
    await change((boxes) => boxes.setDefault(target));
    flow.home(target ? `${target.box} is now the default computer.` : "Bots that follow the default now work locally.", target?.host);
  };
  return (
    <Step flow={flow} submit={save} confirm="Change default" busyLabel="Changing default" disabled={!!target && !data.shared.some((item) => same(item, target))}>
      <Heading title="Change default computer?" />
      <div className="box-panel">
        <Fact label="Current default">{labelOf(data.defaultBox)}</Fact>
        <Fact label="New default">{labelOf(target)}</Fact>
        <Fact label="Bots that follow the default">{names(data.bots.filter((bot) => !data.assigned(bot.id))) || "None"}</Fact>
      </div>
      <Tip callout>{target ? `These bots will share files and sign-ins with bots on ${target.box}. ` : "These bots will work locally. "}
        Files on the previous computer stay there. Bots assigned by name won’t move.</Tip>
    </Step>
  );
}

function ReviewAssignment({ flow, bot, target }: { flow: Flow; bot: Bot; target: Target | null }) {
  const { data } = flow;
  const next = target ?? data.defaultBox;
  const owner = target && data.owner(target);
  const peers = next ? data.members(next).filter(({ id }) => id !== bot.id) : [];
  const save = async () => {
    await change((boxes) => boxes.assign(bot.id, target));
    flow.home(`${bot.name} now uses ${labelOf(next)}.`, next?.host);
  };
  return (
    <Step flow={flow} backLabel="Back" submit={save} confirm="Save assignment" busyLabel="Saving assignment" disabled={!!owner && owner !== bot.id}>
      <Heading title="Change computer?" note={bot.name} lead={<Avatar bot={bot} size="44px" />} />
      <div className="box-panel">
        <Fact label="Current computer">{labelOf(data.current(bot.id))}</Fact>
        <Fact label="New computer">{labelOf(next)}</Fact>
        {next && <Fact label="Files and sign-ins shared with">{names(peers) || "No other bots"}</Fact>}
        <Fact label="Assignment">{!target ? "Follow default" : owner ? "Private computer" : "Stay on this computer"}</Fact>
      </div>
      <Tip callout>Conversation history stays with the bot. Files and sign-ins on the previous computer stay there.
        {data.reserved(bot.id) && !owner && " The private computer stays reserved for this bot."}</Tip>
    </Step>
  );
}

export function AssignBot({ flow, target }: { flow: Flow; target: Target }) {
  const { data } = flow;
  const owner = data.owner(target);
  const [id, choose] = useState(owner ?? data.bots[0]?.id);
  const [review, setReview] = useState(!!owner);
  const bot = data.bots.find((item) => item.id === id);
  if (review && bot) return <ReviewAssignment flow={owner ? flow : { ...flow, back: () => setReview(false) }} bot={bot} target={target} />;
  return (
    <Step flow={flow} submit={() => setReview(true)} confirm="Review change" disabled={!bot}>
      <Heading title="Assign a bot" note={`Choose a bot for ${target.box}.`} />
      <div className="box-panel"><BotPicker bots={data.bots} value={id ?? ""} onPick={choose} /></div>
    </Step>
  );
}

export function BotSettings({ flow, bot, fromRoster }: { flow: Flow; bot: Bot; fromRoster: boolean }) {
  const { data } = flow;
  const assigned = data.assigned(bot.id);
  const current = data.current(bot.id);
  const reserved = data.reserved(bot.id);
  const privateNow = !!reserved && same(reserved, assigned);
  const [mode, setMode] = useState(!assigned ? "default" : privateNow ? "private" : "shared");
  const [shared, setShared] = useState(() => data.shared.find((item) => assigned && !privateNow ? same(item, assigned) : !same(item, current)) ?? data.shared[0]);
  const [review, setReview] = useState(false);
  const draft = useComputerDraft(flow, current?.host ?? "");
  const create = mode === "private" && !reserved;
  const target = mode === "default" ? null : mode === "private" ? reserved : shared;
  const next = target ?? data.defaultBox;
  const peers = next ? data.members(next).filter((item) => item.id !== bot.id) : [];
  const unchanged = target !== undefined && same(target, assigned);
  if (draft.review) return <ReviewComputer flow={flow} draft={draft} bot={bot} isPrivate />;
  if (review && target !== undefined) return <ReviewAssignment flow={{ ...flow, back: () => setReview(false) }} bot={bot} target={target} />;
  return (
    <Step flow={flow} backLabel={fromRoster ? "Bot assignments" : "Your hosts"} submit={unchanged ? flow.back : create ? draft.prepare : () => setReview(true)}
      disabled={create ? !draft.host : target === undefined} confirm={unchanged ? "Done" : create ? "Review computer" : "Review change"}>
      <Heading title={bot.name} note={`Currently on ${labelOf(current)}`} lead={<Avatar bot={bot} size="44px" />} />
      <h3>Computer</h3>
      <div className="box-group">
        <Option title="Use default computer" note={`${labelOf(data.defaultBox)} · Follows your default`} icon={<Icon name="star" />}
          name="use" value="default" checked={mode === "default"} onChange={() => setMode("default")} />
        <Option title="Use an existing computer" note="Choose a shared computer and stay on it." icon={<Icon name="people" />}
          name="use" value="shared" checked={mode === "shared"} onChange={() => setMode("shared")} />
        <Option title={privateNow ? "Keep private computer" : reserved ? "Use reserved computer" : "Create a private computer"}
          note={reserved ? labelOf(reserved) : "Give this bot its own VM or Docker container."} icon={<BoxIcon name="lock" />}
          name="use" value="private" checked={mode === "private"} onChange={() => setMode("private")} />
      </div>
      {mode === "shared" && (data.shared.length ? (
        <div className="box-panel">
          <label className="field"><span>Computer</span>
            <select name="computer" value={shared && labelOf(shared)} onChange={(event) => setShared(data.shared.find((item) => labelOf(item) === event.target.value))}>
              {data.shared.map((item) => <option key={labelOf(item)}>{labelOf(item)}</option>)}
            </select>
          </label>
        </div>
      ) : <Tip>Create a shared computer first.</Tip>)}
      {create ? (
        <>{draft.fields}<Tip>Skydocked will create a new computer for {bot.name}. Existing files and sign-ins stay where they are.</Tip></>
      ) : target !== undefined && (
        <Tip callout>
          <b>{labelOf(next)}</b><br />
          {mode === "private" ? `Only ${bot.name} can use this computer.` : !next ? "This bot works locally." : peers.length ?
            `This bot shares files and browser sign-ins with ${names(peers)}. Each bot gets its own screen.` : "This computer can be shared with other bots."}
          {reserved && mode !== "private" && " Your private computer stays reserved for this bot."}
        </Tip>
      )}
    </Step>
  );
}
