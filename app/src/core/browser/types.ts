/** Places in an action are in the pixels that `width` and `height` count. */
export interface ShownPage {
  readonly kind: "page";
  readonly page: string;
  readonly url: string;
  readonly title: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly image: string;
  readonly width: number;
  readonly height: number;
}

export type BrowserView =
  /** Skydocked has no live view of agentd at the moment. */
  | { readonly kind: "waiting" }
  /** This computer has no Chromium. */
  | { readonly kind: "missing" }
  | { readonly kind: "closed" }
  | ShownPage;

export const PAGE_KEYS = [
  "Enter", "Tab", "Backspace", "Delete", "Escape", "PageUp", "PageDown", "End", "Home", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown",
] as const;
export type PageKey = (typeof PAGE_KEYS)[number];

export type BrowserAction =
  | { readonly kind: "open"; readonly url: string }
  | { readonly kind: "back" | "forward" | "reload" }
  | { readonly kind: "click"; readonly x: number; readonly y: number; readonly count: number }
  | { readonly kind: "scroll"; readonly x: number; readonly y: number; readonly deltaX: number; readonly deltaY: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "key"; readonly key: PageKey };

export interface BrowserRequest {
  readonly botId: string;
  readonly page: string | null;
  readonly action: BrowserAction;
}

export interface BrowserService {
  /** Follows one browser at a time. Null stops it. */
  followBrowser(botId: string | null, onView: (view: BrowserView) => void): Promise<void>;
  actInBrowser(request: BrowserRequest): Promise<void>;
}

export type BrowserSetup =
  /** `unsupported` means that Skydocked has no browser for this computer, so the user has to install one. */
  | { readonly state: "ready" | "missing" | "unsupported" }
  | { readonly state: "installing"; readonly received: number; readonly total: number }
  | { readonly state: "failed"; readonly error: string };

export interface SiteLogin {
  readonly site: string;
  readonly username: string;
}

export interface SiteLogins {
  readonly store: "secret-service" | "encrypted-file";
  readonly logins: readonly SiteLogin[];
}
