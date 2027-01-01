import { useState } from "react";
import type { Target } from "../../core/boxes/types";
import type { Bot } from "../../core/types";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { BotPicker, ReviewComputer, useComputerDraft } from "./Computer";
import { BoxIcon } from "./Machine";
import { listOf, same, type Directory, type SelectedTarget } from "./placement";
import { change } from "./state";
import { Back, Fact, Heading, Option, Step, Tip, type Flow } from "./Steps";

const onto = (data: Directory, target: Target | null) => target ? `works on ${data.labelOf(target)}` : `works directly on ${data.here}`;

/** Says who can reach whose files, and what each Bot still keeps to itself. */
function Sharing({ data, bots, target }: { data: Directory; bots: readonly Bot[]; target: Target }) {
  const peers = data.members(target).filter(({ id }) => !bots.some((bot) => bot.id === id));
  const all = [...bots, ...peers];
  if (!bots.length) return <>Bots that follow the default will work on {target.box}. </>;
  if (all.length < 2) return <>No other bot uses {target.box} yet. </>;
  return <>{listOf(all)} will share files and installed software on {target.box}. Each bot has its own screen and its own browser sign-ins. </>;
}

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
                <span className="box-grow"><b>{bot.name}</b><small>{data.labelOf(data.current(bot.id))}</small></span>
                <Tag label={!target ? "Default" : data.owner(target) ? "Private" : "Shared"} />
                <Icon name="chevronRight" size={15} />
              </button>
            );
          })}
        </div>
      ) : <Tip>Create a bot to assign it to a computer.</Tip>}
      <Tip>{data.defaultBox ? "Bots set to Default follow your default computer." : `Bots set to Default work directly on ${data.here} until you choose a default computer.`} Bots with their own assignment stay on that computer.</Tip>
    </>
  );
}

function ReviewAgain() {
  return <Tip callout>Skydocked can’t verify this computer. Go back and select it again. If the problem continues, update Skydocked on the server.</Tip>;
}

export function ChangeDefault({ flow, target }: { flow: Flow; target: SelectedTarget | null }) {
  const { data } = flow;
  const reviewed = data.review(target);
  const followers = data.bots.filter((bot) => !data.assigned(bot.id));
  const save = async () => {
    if (reviewed === undefined) return;
    await change((boxes) => boxes.setDefault(reviewed));
    flow.home(target ? `${target.box} is now the default computer.` : `Bots that follow the default now work directly on ${data.here}.`, target?.host);
  };
  return (
    <Step flow={flow} submit={save} confirm={target ? "Change default" : "Stop using it"} busyLabel="Changing the default"
      disabled={reviewed === undefined || (!!target && !data.shared.some((item) => same(item, target)))}>
      <Heading title={target ? "Change default computer?" : "Stop using a default computer?"} />
      {reviewed === undefined && <ReviewAgain />}
      <div className="box-panel">
        <Fact label="Default now">{data.labelOf(data.defaultBox)}</Fact>
        <Fact label="New default">{data.labelOf(target)}</Fact>
        <Fact label="Bots that follow the default">{listOf(followers) || "None"}</Fact>
      </div>
      <Tip callout>
        {target ? <Sharing data={data} bots={followers} target={target} /> : `Bots that follow the default will work directly on ${data.here}, as they did before you had a default computer. `}
        {data.defaultBox ? `Files stay on ${data.defaultBox.box}. ` : `Files on ${data.here} stay there. `}
        Bots with their own assignment do not move.
      </Tip>
    </Step>
  );
}

function ReviewAssignment({ flow, bot, target }: { flow: Flow; bot: Bot; target: SelectedTarget | null }) {
  const { data } = flow;
  const reviewed = data.review(target);
  const now = data.current(bot.id);
  const next = target ?? data.defaultBox;
  const owner = target ? data.owner(target) : undefined;
  const moves = !same(now, next);
  const save = async () => {
    if (reviewed === undefined) return;
    await change((boxes) => boxes.assign(bot.id, reviewed));
    flow.home(`${bot.name} now ${onto(data, next)}.`, next?.host);
  };
  return (
    <Step flow={flow} backLabel="Back" submit={save} confirm="Save assignment" busyLabel="Saving the assignment" disabled={reviewed === undefined || (!!owner && owner !== bot.id)}>
      <Heading title={moves ? "Change computer?" : "Change assignment?"} note={bot.name} lead={<Avatar bot={bot} size="44px" />} />
      {reviewed === undefined && <ReviewAgain />}
      <div className="box-panel">
        <Fact label="Computer now">{data.labelOf(now)}</Fact>
        <Fact label="New computer">{data.labelOf(next)}</Fact>
        <Fact label="Assignment">{!target ? "Follows the default" : owner ? "Private computer" : "Stays on this computer"}</Fact>
      </div>
      <Tip callout>
        {next && (owner ? `Only ${bot.name} can use ${next.box}. ` : <Sharing data={data} bots={[bot]} target={next} />)}
        {moves && `${bot.name} keeps its conversations. Files and browser sign-ins stay ${now ? `on ${now.box}` : `on ${data.here}`}.`}
        {data.reserved(bot.id) && !owner && ` ${data.reserved(bot.id)!.box} stays reserved for ${bot.name}.`}
      </Tip>
    </Step>
  );
}

export function AssignBot({ flow, target }: { flow: Flow; target: SelectedTarget }) {
  const { data } = flow;
  const owner = data.owner(target);
  const [id, choose] = useState(owner ?? data.bots[0]?.id);
  const [review, setReview] = useState(!!owner);
  const bot = data.bots.find((item) => item.id === id);
  const stale = !data.review(target);
  if (review && bot) return <ReviewAssignment flow={owner ? flow : { ...flow, back: () => setReview(false) }} bot={bot} target={target} />;
  return (
    <Step flow={flow} submit={() => setReview(true)} confirm="Review change" disabled={!bot || stale}>
      <Heading title="Assign a bot" note={`Choose a bot for ${target.box}.`} />
      {stale && <ReviewAgain />}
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
  const [privateTarget, setPrivateTarget] = useState(() => reserved && data.select(reserved));
  const [shared, setShared] = useState(() => data.shared.find((item) => assigned && !privateNow ? same(item, assigned) : !same(item, current)) ?? data.shared[0]);
  const [review, setReview] = useState(false);
  const draft = useComputerDraft(flow, current?.host ?? "", bot.name);
  const create = mode === "private" && !reserved && !privateTarget;
  const target = mode === "default" ? null : mode === "private" ? privateTarget : shared;
  const stale = target && (!data.review(target) || (mode === "private" ? !same(target, reserved) : !!data.owner(target)));
  const next = target ?? data.defaultBox;
  const peers = next ? data.members(next).filter((item) => item.id !== bot.id) : [];
  const unchanged = target !== undefined && same(target, assigned);
  if (draft.review) return <ReviewComputer flow={flow} request={draft.review} back={draft.back} />;
  if (review && target !== undefined) return <ReviewAssignment flow={{ ...flow, back: () => setReview(false) }} bot={bot} target={target} />;
  return (
    <Step flow={flow} backLabel={fromRoster ? "Bot assignments" : "Your hosts"} submit={unchanged ? flow.back : create ? (form) => draft.prepare(form, bot, true) : () => setReview(true)}
      disabled={create ? !draft.host : target === undefined || !!stale} confirm={unchanged ? "Done" : create ? "Review computer" : "Review change"}>
      <Heading title={bot.name} note={current ? `Works on ${data.labelOf(current)}` : `Works directly on ${data.here}`} lead={<Avatar bot={bot} size="44px" />} />
      <h3>Computer</h3>
      <div className="box-group">
        <Option title="Use default computer" note={data.defaultBox ? `${data.labelOf(data.defaultBox)}. Follows your default.` : `${data.labelOf(null)}, until you choose a default computer.`} icon={<Icon name="star" />}
          name="use" value="default" checked={mode === "default"} onChange={() => setMode("default")} />
        <Option title="Use an existing computer" note="Choose a shared computer and stay on it." icon={<Icon name="people" />}
          name="use" value="shared" checked={mode === "shared"} onChange={() => setMode("shared")} />
        <Option title={privateNow ? "Keep private computer" : reserved ? "Use reserved computer" : "Create a private computer"}
          note={reserved ? data.labelOf(reserved) : "Give this bot its own VM or Docker container."} icon={<BoxIcon name="lock" />}
          name="use" value="private" checked={mode === "private"} onChange={() => { setPrivateTarget(reserved && data.select(reserved)); setMode("private"); }} />
      </div>
      {mode === "private" && !privateTarget && reserved && (
        <Tip callout>
          {bot.name} already has a private computer. Review {data.labelOf(reserved)} before changing its assignment.{" "}
          <button className="box-text" type="button" data-action="review-reservation" onClick={() => flow.home("", reserved.host)}>View host</button>
        </Tip>
      )}
      {stale && <ReviewAgain />}
      {mode === "shared" && (data.shared.length ? (
        <div className="box-panel">
          <label className="field"><span>Computer</span>
            <select name="computer" value={!stale && shared ? data.labelOf(shared) : ""} onChange={(event) => setShared(data.shared.find((item) => data.labelOf(item) === event.target.value))}>
              {(!shared || stale) && <option disabled value="">Select a computer</option>}
              {data.shared.map((item) => <option key={data.labelOf(item)}>{data.labelOf(item)}</option>)}
            </select>
          </label>
        </div>
      ) : <Tip>You have no shared computer yet. Go to Your hosts and select New computer.</Tip>)}
      {create ? (
        <>{draft.fields}<Tip>Skydocked creates a new computer for {bot.name}. Its files and browser sign-ins stay where they are now.</Tip></>
      ) : target !== undefined && (
        <Tip callout>
          <b>{data.labelOf(next)}</b><br />
          {mode === "private" ? `Only ${bot.name} can use this computer.` : !next ? `${bot.name} uses the files and programs on ${data.here}.` : peers.length ?
            `${bot.name} shares files and installed software with ${listOf(peers)}. Each bot has its own screen and its own browser sign-ins.` : `No other bot uses this computer yet.`}
          {reserved && mode !== "private" && ` ${reserved.box} stays reserved for ${bot.name}.`}
        </Tip>
      )}
    </Step>
  );
}
