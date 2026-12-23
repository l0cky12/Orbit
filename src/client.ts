import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEndpoint } from './config.js';
import type { StopResult } from './engine.js';
import type { AgentEvent } from './events.js';

export class ApiClient {
  readonly #url: string;
  readonly #token: string;

  constructor(url: string, token: string) {
    this.#url = url;
    this.#token = token;
  }

  static fromHome(home: string): ApiClient {
    if (!existsSync(join(home, 'endpoint.json'))) throw new Error(`no daemon has run with home ${home}; start one with agentd`);
    return new ApiClient(readEndpoint(home), readFileSync(join(home, 'token'), 'utf8').trim());
  }

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.#fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return (await response.json()) as T;
  }

  async stopTurn(sessionId: string, turnId?: string): Promise<Exclude<StopResult, 'unknown_session'>> {
    const { result } = await this.call<{ result: Exclude<StopResult, 'unknown_session'> }>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/stop`, { turnId });
    return result;
  }

  async *events(sessionId: string | null, after = 0, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const path = sessionId === null ? '/v1/stream' : `/v1/sessions/${encodeURIComponent(sessionId)}/stream`;
    const response = await this.#fetch(path, { headers: { 'last-event-id': String(after) }, ...(signal ? { signal } : {}) });
    if (!response.body) return;
    let buffered = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffered += chunk;
      const frames = buffered.split('\n\n');
      buffered = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame.split('\n').find((line) => line.startsWith('data: '));
        if (data) yield JSON.parse(data.slice('data: '.length)) as AgentEvent;
      }
    }
  }

  async #fetch(path: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.#url}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${this.#token}` } });
    } catch (error) {
      throw new Error(`cannot reach the daemon at ${this.#url}: ${String(error)}`);
    }
    if (!response.ok) {
      const { error } = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(`${response.status}: ${error ?? response.statusText}`);
    }
    return response;
  }
}
