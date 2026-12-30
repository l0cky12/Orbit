import { useState } from "react";
import { isSimulated } from "../../native/bridge";
import type { CloudAccount, CloudAction, CloudBox } from "../../core/cloud/types";
import { openMenu } from "../../ui/overlay-state";
import { ask, Field, textIn } from "../dialogs/form";
import { Row, Section } from "../dialogs/setting-rows";
import { Icon } from "../Icon";
import "./cloud.css";
import { act, useCloud } from "./state";
import { canRestart, describePlan, isSubscribed, newBoxName, nextPlan, noteOfBox, noteOfPlan, planOf, quotaOf, statusOf, whyNoBox } from "./words";

type Busy = CloudAction["kind"] | null;

function SignIn({ busy }: { busy: Busy }) {
  const [isNew, setNew] = useState(false);
  const confirm = isNew ? "Create account" : "Sign in";
  return (
    <form
      className="cloud-sign-in"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void act({ kind: isNew ? "sign_up" : "sign_in", email: textIn(form, "email"), password: textIn(form, "password") });
      }}
    >
      <p>A cloud box is a computer for your Bots that stays on when this one is off. Skydocked runs it for you.</p>
      <Field label="Email" name="email" type="email" autoComplete="username" maxLength={254} required />
      <Field
        label={isNew ? "Password, 12 characters or more" : "Password"} name="password" type="password"
        autoComplete={isNew ? "new-password" : "current-password"} minLength={isNew ? 12 : 1} maxLength={200} required
      />
      <div className="cloud-buttons">
        <button type="submit" className="pill is-solid" disabled={busy !== null}>
          {busy === "sign_in" || busy === "sign_up" ? "One moment" : confirm}
        </button>
        <button type="button" className="pill is-bare" onClick={() => setNew(!isNew)}>
          {isNew ? "I have an account" : "Create an account"}
        </button>
      </div>
    </form>
  );
}

const Plans = ({ account, busy }: { account: CloudAccount; busy: Busy }) => (
  <Section title={account.standing === "ended" ? "Your plan has ended" : "Choose a plan"}>
    {account.plans.map((plan) => (
      <Row key={plan.id} label={plan.name} note={describePlan(plan)}>
        <button className="pill is-quiet" data-plan={plan.id} aria-label={`Choose ${plan.name}`} disabled={busy !== null} onClick={() => void act({ kind: "choose_plan", plan: plan.id })}>
          Choose
        </button>
      </Row>
    ))}
  </Section>
);

function Plan({ account, busy }: { account: CloudAccount; busy: Busy }) {
  const { boxes, quota, standing } = account;
  const manage = () => void act({ kind: "manage_billing" });
  return (
    <Section title="Plan">
      <div className="cloud-plan" data-standing={standing}>
        <Row label={planOf(account)?.name ?? "Your plan"} note={noteOfPlan(account)}>
          {standing === "good" && nextPlan(account) && (
            <button className="pill is-solid" data-action="cloud-upgrade" disabled={busy !== null} onClick={manage}>
              Upgrade
            </button>
          )}
          <button className={standing !== "good" ? "pill is-solid" : "pill is-quiet"} data-action="cloud-billing" disabled={busy !== null} onClick={manage}>
            Manage billing
          </button>
        </Row>
        {quota > 0 && <div className="cloud-quota">
          <span>{quotaOf(account)}</span>
          <div className="cloud-meter" role="meter" aria-label="Boxes in use" aria-valuemin={0} aria-valuemax={quota} aria-valuenow={Math.min(boxes.length, quota)} aria-valuetext={quotaOf(account)}>
            <i style={{ width: `${Math.min(100, (boxes.length / quota) * 100)}%` }} />
          </div>
        </div>}
      </div>
    </Section>
  );
}

const confirmDelete = ({ id, name }: CloudBox) =>
  ask({
    title: `Delete ${name}?`,
    text: "This deletes the box and every file on it. You cannot undo it.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => void act({ kind: "delete_box", id }),
  });

function BoxRow({ box, busy }: { box: CloudBox; busy: Busy }) {
  const { id, name, status, isHome } = box;
  return (
    <Row label={name} note={noteOfBox(box)}>
      <span className="cloud-status" data-status={status}>{statusOf(box)}</span>
      {status === "running" && !isHome && (
        <button className="pill is-quiet" data-open-box={id} aria-label={`Open ${name}`} disabled={busy !== null} onClick={() => void act({ kind: "open_box", id })}>
          Open
        </button>
      )}
      <button
        className="round" aria-label={`More for ${name}`} aria-haspopup="menu" disabled={busy !== null || status === "deleting"}
        onClick={(event) =>
          openMenu(event.currentTarget, [
            { label: "Restart", icon: "refresh", disabled: !canRestart(box), run: () => void act({ kind: "restart_box", id }) },
            ...(isHome ? [] : [{ label: "Delete", icon: "trash", danger: true, run: () => confirmDelete(box) } as const]),
          ], { side: "end", width: 170 })}
      >
        <Icon name="more" size={16} />
      </button>
    </Row>
  );
}

function Boxes({ account, busy }: { account: CloudAccount; busy: Busy }) {
  const reason = whyNoBox(account);
  if (!isSubscribed(account) && account.boxes.length === 0) return null;
  return (
    <Section title="Boxes">
      {account.boxes.map((box) => <BoxRow key={box.id} box={box} busy={busy} />)}
      {isSubscribed(account) && (
        <Row label="New box" note={reason ?? "A Debian 13 computer, ready in a few minutes"}>
          <button className="pill is-quiet" data-action="cloud-create" disabled={busy !== null || reason !== null} onClick={() => void act({ kind: "create_box", name: newBoxName(account.boxes) })}>
            Create
          </button>
        </Row>
      )}
    </Section>
  );
}

export function CloudPage() {
  const { view, trouble, away, busy } = useCloud();
  const problem = trouble ?? away;
  return (
    <div className="cloud" aria-busy={busy !== null}>
      {isSimulated && <p className="cloud-note">Simulated. Nothing is sent or charged here, so do not type a real password.</p>}
      {problem && <p className="cloud-trouble" role="alert">{problem}</p>}
      {view?.state === "not_configured" && (
        <p className="cloud-note">
          Skydocked Cloud is not set up on this computer. Set <code>cloudUrl</code> in the <code>config.json</code> of agentd to the address of your Skydocked Cloud, then start agentd again.
        </p>
      )}
      {view?.state === "signed_out" && <SignIn busy={busy} />}
      {view?.state === "signed_in" && (
        <>
          {isSubscribed(view.account) || view.account.standing === "on_hold" ? <Plan account={view.account} busy={busy} /> : <Plans account={view.account} busy={busy} />}
          <Boxes account={view.account} busy={busy} />
          <Section title="Account">
            <Row label={view.account.email}>
              <button className="pill is-quiet" data-action="cloud-sign-out" disabled={busy !== null} onClick={() => void act({ kind: "sign_out" })}>
                Sign out
              </button>
            </Row>
          </Section>
        </>
      )}
    </div>
  );
}
