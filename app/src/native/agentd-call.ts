export type AgentdCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdCall(prefix: string, send: typeof fetch = (...request) => fetch(...request)): AgentdCall {
  return async (method, path, body) => {
    const response = await send(`${prefix}${path}`, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  };
}
