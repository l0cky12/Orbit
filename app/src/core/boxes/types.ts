export type BoxState = "starting" | "running" | "unhealthy" | "stopped";
export interface Box {
  readonly name: string;
  /** Older servers cannot safely assign or delete a computer by name. */
  readonly instanceId?: string;
  readonly conflict?: boolean;
  readonly state: BoxState;
  /** The Bot that this computer is kept for. Without it, Bots can share the computer. */
  readonly privateBot?: string;
  /** What a computer in setup is doing, or why its setup failed. */
  readonly detail?: string;
}

export type Platform = "docker" | "hv" | "pve" | "nas" | "vs" | "vb";

export type Setting = "image" | "storage" | "template" | "user" | "network" | "node" | "bridge" | "certificate";

interface HostPlace {
  readonly name: string;
  readonly address: string;
  /** Docker when it is missing. */
  readonly platform?: Platform;
  readonly settings?: Readonly<Partial<Record<Setting, string>>>;
}
export interface NewHost extends HostPlace {
  readonly token?: string;
}
export type HostStatus =
  | { readonly state: "ready"; readonly engine: string; readonly hasImage: boolean; readonly phoneReady: boolean }
  | { readonly state: "error"; readonly kind: string; readonly message: string };
export interface BoxHost extends HostPlace {
  readonly status: HostStatus;
  readonly boxes: readonly Box[];
}

export interface BoxConnection {
  readonly desktopUrl: string;
  readonly phone: { readonly address: string; readonly token: string } | null;
}

export interface Target {
  readonly host: string;
  readonly box: string;
}

export interface ReviewedTarget extends Target {
  readonly instanceId: string;
}

interface Assignment {
  readonly bot: string;
  readonly target: Target;
}
export interface Placement {
  /** Bots without an assignment work here. Without a default, they work directly on this PC. */
  readonly defaultBox: Target | null;
  readonly assignments: readonly Assignment[];
  readonly privateBoxes: readonly Assignment[];
}

/** How a Home in the cloud reaches the network of its owner. */
export interface BoxNetwork {
  readonly connected: boolean;
  readonly sshKey: string;
}

export interface Detection {
  readonly platform: Platform;
  readonly address: string;
  readonly available: boolean;
  readonly detail: string;
}
