export interface CloudPlan {
  readonly id: string;
  readonly name: string;
  readonly boxes: number;
}

export interface CloudBox {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: string;
  /** The box that Skydocked Home runs on. It is reserved, so Skydocked neither opens nor deletes it here. */
  readonly isHome?: true;
  /** A failed creation is waiting for payment before it can be retried. */
  readonly paymentDue?: true;
}

export interface CloudAccount {
  readonly email: string;
  readonly plan: string | null;
  readonly standing: string;
  readonly quota: number;
  readonly endsAt: string | null;
  readonly plans: readonly CloudPlan[];
  readonly boxes: readonly CloudBox[];
}

export type CloudView =
  | { readonly state: "not_configured" | "signed_out" }
  | { readonly state: "signed_in"; readonly account: CloudAccount };

export type CloudAction =
  | { readonly kind: "sign_up" | "sign_in"; readonly email: string; readonly password: string }
  | { readonly kind: "sign_out" | "manage_billing" }
  | { readonly kind: "choose_plan"; readonly plan: string }
  | { readonly kind: "create_box"; readonly name: string }
  | { readonly kind: "open_box" | "restart_box" | "delete_box"; readonly id: string };
