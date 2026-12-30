import type { CloudAccount, CloudBox, CloudPlan } from "../../core/cloud/types";

const STATUS: Readonly<Record<string, string>> = {
  provisioning: "Creating",
  restarting: "Restarting",
  running: "Running",
  suspended: "Paused",
  failed: "Trying again",
  deleting: "Deleting",
};

const boxes = (count: number) => `${count} ${count === 1 ? "box" : "boxes"}`;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export const canRestart = ({ status, paymentDue }: CloudBox) => status === "running" || (status === "failed" && !paymentDue);
export const statusOf = ({ status, paymentDue }: CloudBox) => paymentDue ? "Payment due" : STATUS[status] ?? "Changing";

const HOME_BOX = "Skydocked Home runs on this box. Sign in to Skydocked Home to use it.";
export const RESERVED = "This box runs Skydocked Home, so it cannot be opened or deleted here.";

export function noteOfBox({ status, isHome, paymentDue }: CloudBox): string | undefined {
  if (paymentDue) return "Skydocked Cloud will try again after you update your payment.";
  if (isHome && status === "running") return HOME_BOX;
  if (status === "suspended") return "Your plan does not cover this box now. Its files are kept.";
  if (status === "failed") return "The box did not start. Skydocked Cloud tries again on its own.";
  if (status === "provisioning") return "This can take a few minutes.";
  return undefined;
}

export const isChanging = ({ status }: CloudBox) => status !== "running" && status !== "suspended";

export const quotaOf = ({ boxes: { length }, quota }: CloudAccount) => `${length} / ${boxes(quota)}`;

export const planOf = ({ plan, plans }: CloudAccount): CloudPlan | undefined => plans.find(({ id }) => id === plan);

export const isSubscribed = ({ standing }: CloudAccount) => standing === "good" || standing === "past_due";

export function noteOfPlan({ standing, endsAt }: CloudAccount): string {
  if (standing === "on_hold") return "Your plan is on hold until you pay its open invoice. Your boxes are paused, and their files are kept.";
  if (standing === "past_due") return "Your last payment failed. Update your card to keep your boxes running.";
  return endsAt ? `Ends on ${dayOf(endsAt)}. Your boxes pause then, and their files are kept.` : "Your boxes stay on while this computer is off.";
}

export const nextPlan = ({ plans, quota }: CloudAccount): CloudPlan | undefined => plans.filter((plan) => plan.boxes > quota).sort((a, b) => a.boxes - b.boxes)[0];

export function whyNoBox(account: CloudAccount): string | null {
  if (account.standing === "past_due") return "Update your card first.";
  if (account.boxes.length < account.quota) return null;
  const next = nextPlan(account);
  if (account.boxes.some(({ isHome }) => isHome)) return next ? `Skydocked Home uses one box. ${next.name} has room for ${boxes(next.boxes)}.` : "Skydocked Home uses one box, and your plan is full.";
  return next ? `Your plan is full. ${next.name} has room for ${boxes(next.boxes)}.` : "Your plan is full. Delete a box to make room.";
}

export const describePlan = ({ boxes: count }: CloudPlan) => `${boxes(count)} that ${count === 1 ? "stays" : "stay"} on day and night`;

export function newBoxName(taken: readonly CloudBox[]): string {
  const names = new Set(taken.map(({ name }) => name));
  let number = 1;
  while (names.has(`Box ${number}`)) number++;
  return `Box ${number}`;
}
