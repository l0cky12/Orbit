export type BoxState = "starting" | "running" | "unhealthy" | "stopped";
export interface Box {
  readonly name: string;
  readonly state: BoxState;
}

export interface NewHost {
  readonly name: string;
  /** `ssh://user@host` or `unix:///path/to/docker.sock` */
  readonly address: string;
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
