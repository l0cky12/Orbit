export type BoxState = "starting" | "running" | "unhealthy" | "stopped";
export interface Box {
  readonly name: string;
  readonly state: BoxState;
}

export type Platform = "docker" | "hv" | "pve" | "nas" | "vs" | "vb";

export interface NewHost {
  readonly name: string;
  readonly address: string;
  readonly platform?: Platform;
  readonly token?: string;
  readonly settings?: Record<string, string>;
}
export type HostStatus =
  | { readonly state: "ready"; readonly engine: string; readonly hasImage: boolean; readonly phoneReady: boolean }
  | { readonly state: "error"; readonly kind: string; readonly message: string };
export interface BoxHost extends NewHost {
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

export interface Placement {
  readonly defaultBox: Target | null;
  readonly assignments: readonly { bot: string; target: Target }[];
  readonly privateBoxes: readonly { bot: string; target: Target }[];
}

export interface Detection {
  readonly platform: Platform;
  readonly address: string;
  readonly available: boolean;
  readonly detail: string;
}
