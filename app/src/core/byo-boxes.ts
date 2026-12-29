interface Choice {
  readonly id: string;
  readonly label: string;
}

export type BoxState = "starting" | "running" | "stopping" | "stopped" | "unhealthy";

/** The region and the size are null when the cloud did not finish creating the box. */
export interface CloudBox {
  readonly name: string;
  readonly state: BoxState;
  readonly region: string | null;
  readonly size: string | null;
}

export interface Cloud {
  readonly id: string;
  readonly label: string;
  readonly tokenUrl: string;
  readonly tokenHelp: string;
  readonly needsTailscaleKey: boolean;
  readonly wakesOnConnect: boolean;
  readonly stoppedCost: string;
  readonly priceNote: string;
  readonly connectHelp: string;
  readonly regions: readonly Choice[];
  readonly sizes: readonly (Choice & { readonly price: string; readonly recommended?: true })[];
  readonly status:
    | { readonly state: "no_token" }
    | { readonly state: "ready"; readonly boxes: readonly CloudBox[] }
    | { readonly state: "error" | "keychain_error"; readonly message: string };
}

export interface BoxSpec {
  readonly name: string;
  readonly region: string;
  readonly size: string;
  readonly tailscaleKey?: string;
}

export interface CloudBoxConnection {
  readonly desktopUrl: string;
  readonly phone: { readonly address: string; readonly token: string };
}

export interface ByoBoxesClient {
  overview(): Promise<readonly Cloud[]>;
  saveToken(cloud: string, value: string): Promise<void>;
  deleteToken(cloud: string): Promise<void>;
  create(cloud: string, spec: BoxSpec): Promise<void>;
  start(cloud: string, name: string): Promise<void>;
  stop(cloud: string, name: string): Promise<void>;
  destroy(cloud: string, name: string): Promise<void>;
  connect(cloud: string, name: string): Promise<CloudBoxConnection>;
}

export const isChanging = (cloud: Cloud) => cloud.status.state === "ready" && cloud.status.boxes.some(({ state }) => state === "starting" || state === "stopping");

export const hasToken = ({ status }: Cloud) => status.state === "ready" || status.state === "error";

/** What the user pays for the box in the state that it is in. */
export function costOf({ sizes, stoppedCost }: Cloud, { state, size }: CloudBox): string {
  const price = sizes.find(({ id }) => id === size)?.price;
  if (state === "stopped") return stoppedCost;
  if (state === "unhealthy") return "It can still cost money. Destroy it if it does not recover.";
  return price ?? "Skydocked does not know the price of this size.";
}
