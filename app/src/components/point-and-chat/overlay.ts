import { createStore } from "../../lib/store";
import type { Answer } from "./annotations";

/** What Point & Chat needs from the desktop. The browser preview uses a sample. */
export interface ScreenService {
  capture(): Promise<HTMLCanvasElement>;
  /** The desktop keeps the window hidden until then, so that it never shows an empty one. */
  show(): Promise<void>;
  ask(question: string, picture: HTMLCanvasElement): Promise<Answer>;
  captureAgain(): Promise<void>;
  dismiss(): Promise<void>;
}

export interface OverlayState {
  readonly phase: "capturing" | "ready" | "asking" | "uncaptured";
  readonly picture: HTMLCanvasElement | null;
  readonly answer: Answer | null;
  readonly trouble: string | null;
}

export type Overlay = ReturnType<typeof createOverlay>;

export function createOverlay(service: ScreenService, troubleOf: (error: unknown) => string) {
  const state = createStore<OverlayState>({ phase: "capturing", picture: null, answer: null, trouble: null });
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      state.set({ trouble: troubleOf(error) });
    }
  };
  return {
    get: state.get,
    subscribe: state.subscribe,
    async open() {
      try {
        state.set({ phase: "ready", picture: await service.capture() });
      } catch (error) {
        state.set({ phase: "uncaptured", trouble: troubleOf(error) });
      }
      await attempt(service.show);
    },
    async ask(text: string) {
      const { phase, picture } = state.get();
      const question = text.trim();
      if (phase !== "ready" || !picture || !question) return;
      state.set({ phase: "asking", answer: null, trouble: null });
      try {
        state.set({ phase: "ready", answer: await service.ask(question, picture) });
      } catch (error) {
        state.set({ phase: "ready", trouble: troubleOf(error) });
      }
    },
    clear: () => state.set({ answer: null, trouble: null }),
    captureAgain: () => attempt(service.captureAgain),
    dismiss: () => attempt(service.dismiss),
  };
}
