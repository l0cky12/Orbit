import type { CloudAccount, CloudAction, CloudBox, CloudPlan, CloudView } from "../../core/cloud/types";
import type { CloudClient } from "./client";

const PLANS: readonly CloudPlan[] = [
  { id: "starter", name: "Starter", boxes: 1 },
  { id: "pro", name: "Pro", boxes: 3 },
  { id: "team", name: "Team", boxes: 10 },
];
const CHANGE_MS = 1_500;

export function sampleCloud(): CloudClient {
  let account: CloudAccount | null = null;
  let serial = 0;

  const view = (): CloudView => (account ? { state: "signed_in", account } : { state: "signed_out" });
  const update = (change: Partial<CloudAccount>) => {
    if (account) account = { ...account, ...change };
  };
  const setBox = (id: string, change: Partial<CloudBox>) => update({ boxes: (account?.boxes ?? []).map((box) => (box.id === id ? { ...box, ...change } : box)) });
  const settle = (id: string) => void setTimeout(() => setBox(id, { status: "running" }), CHANGE_MS);

  function perform(action: CloudAction) {
    switch (action.kind) {
      case "sign_up":
      case "sign_in":
        account = { email: action.email, plan: null, standing: "none", quota: 0, endsAt: null, plans: PLANS, boxes: [] };
        return;
      case "sign_out":
        account = null;
        return;
      case "choose_plan":
        return update({ plan: action.plan, standing: "good", quota: PLANS.find(({ id }) => id === action.plan)?.boxes ?? 0 });
      case "create_box": {
        if (!account || account.boxes.length >= account.quota) throw new Error("Your plan has no room for another box.");
        const id = `sample${++serial}`;
        update({ boxes: [...account.boxes, { id, name: action.name, status: "provisioning", createdAt: new Date().toISOString() }] });
        return settle(id);
      }
      case "restart_box":
        setBox(action.id, { status: "restarting" });
        return settle(action.id);
      case "delete_box":
        return update({ boxes: (account?.boxes ?? []).filter(({ id }) => id !== action.id) });
      case "manage_billing":
      case "open_box":
        throw new Error("This is a simulation, so there is no page to open.");
    }
  }

  return {
    view: async () => view(),
    async act(action) {
      perform(action);
      return view();
    },
  };
}
