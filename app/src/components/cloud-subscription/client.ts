import type { CloudAction, CloudView } from "../../core/cloud/types";
import { selectClient, shell } from "../../native/bridge";
import { sampleCloud } from "./sample";

export interface CloudClient {
  view(): Promise<CloudView>;
  act(action: CloudAction): Promise<CloudView>;
}

type Send = (path: string, init?: RequestInit) => Promise<Response>;

export function agentdCloud(send: Send = (path, init) => fetch(path, init), open: (url: string) => void = (url) => void window.open(url, "_blank", "noopener")): CloudClient {
  async function call<T>(init?: RequestInit): Promise<T> {
    const response = await send("/v1/cloud", init);
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  }
  return {
    view: () => call<CloudView>(),
    async act(action) {
      const answer = await call<{ view: CloudView; open: string | null }>({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action) });
      if (answer.open) open(answer.open);
      return answer.view;
    },
  };
}

export const client = selectClient<CloudClient>({ view: shell.cloudView, act: shell.actOnCloud }, sampleCloud, agentdCloud);
