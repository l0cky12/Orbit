import { createInterface } from "node:readline";
import { gate } from "./cast.js";
import { expect, it } from "vitest";
import { makeHome, Session, spawnDaemon } from "./helpers.js";
import { candidate, delta, startServer } from "./model-server.js";
import type { AgentEvent } from "../src/events.js";

type Update = AgentEvent | { kind: "assistant_draft"; seq: number; turnId: string; text: string };
const frame = (event: object) => ("type" in event ? `event: ${event.type}\n` : "") + `data: ${JSON.stringify(event)}\n\n`;

it.each(["openai", "anthropic", "xai", "gemini", "openrouter", "ollama", "openai-compatible"])(
  "%s streams before EOF, reconnects and reopens once", async kind => {
    const key = "fake-stream-key-0123456789";
    const release = gate();
    const anthropic = kind === "anthropic";
    const part = (text: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    const server = await startServer(async response => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const first = anthropic ? [
        { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, part("Hello"),
      ] : [kind === "gemini" ? candidate([{ text: "Hello" }]) : delta({ content: "Hello" })];
      response.write(first.map(frame).join(""));
      await release.opened;
      const rest = anthropic ? [
        part(" world"), { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ] : [kind === "gemini" ? candidate([{ text: " world" }], "STOP") : delta({ content: " world" }, "stop")];
      response.end(rest.map(frame).join(""));
    });
    const provider = anthropic ? { kind, baseURL: server.url.slice(0, -3) } : { kind, model: "m", baseURL: server.url, apiKeyName: "STREAM_KEY" };
    const { api } = await spawnDaemon(makeHome({ provider }), { env: {
      STREAM_KEY: key, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_CUSTOM_HEADERS: "",
    } });
    const session = await Session.create(api);
    const path = `/v1/sessions/${session.id}`;
    let resumed = false;
    let cursor = 0;
    const follow = async (reconnect: boolean) => {
      const stream = await api.request(`${path}/stream?text=1&after=${cursor}`, { signal: AbortSignal.timeout(10000) });
      try {
        for await (const line of createInterface({ input: stream })) {
          if (!line.startsWith("data: ")) continue;
          const event = JSON.parse(line.slice(6)) as Update;
          if (event.kind === "assistant_draft") {
            if (resumed) continue;
            expect(event.seq).toBe(cursor);
            expect(event.text).toBe("Hello");
            if (!reconnect) return;
            resumed = true;
            release.open();
          } else cursor = event.seq;
          if (event.kind === "turn_ended") return;
        }
        throw new Error("stream closed");
      } finally {
        stream.destroy();
      }
    };
    try {
      const start = performance.now();
      await api.call("POST", path + "/messages?concurrent=1", { turnId: "test", text: "greet me" });
      await follow(false);
      const visible = performance.now() - start;
      expect((await session.events()).some(e => e.kind === "assistant_message")).toBe(false);
      await follow(true);
      expect(resumed).toBe(true);
      console.info(kind, "stream ms", Math.round(visible), Math.round(performance.now() - start));
      const saved = await new Session(api, session.id).events();
      expect(saved.filter(e => e.kind === "assistant_message")).toHaveLength(1);
      expect(await session.reply()).toBe("Hello world");
      expect(server.received).toHaveLength(1);
    } finally {
      release.open();
    }
  },
);

it("withholds a split key and discards the paused reply on Stop", async () => {
  const value = "stream-marker-" + crypto.randomUUID();
  const server = await startServer(response => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(frame(delta({ content: "Answer " + value.slice(0, 13) })));
    response.write(frame(delta({ content: value.slice(13) + "!" })));
  });
  const { api } = await spawnDaemon(makeHome({ provider: { kind: "openai", model: "m", baseURL: server.url, apiKeyName: "STREAM_KEY" } }), { env: { STREAM_KEY: value } });
  const session = await Session.create(api);
  const stream = await api.request(`/v1/sessions/${session.id}/stream?text=1`, { signal: AbortSignal.timeout(10000) });
  await session.post("hello", "one");
  let draft = "";
  let stopped = false;
  try {
    for await (const line of createInterface({ input: stream })) {
      if (!line.startsWith("data: ")) continue;
      expect(line).not.toContain(value.slice(0, 13));
      const event = JSON.parse(line.slice(6)) as Update;
      if (event.kind === "assistant_draft") draft = event.text;
      if (event.kind === "assistant_draft" && event.text.endsWith("!")) {
        expect(draft).toBe("Answer [redacted:STREAM_KEY]!");
        await api.stopTurn(session.id, "one");
        stopped = true;
      }
      if (event.kind === "turn_ended") break;
    }
    expect(stopped).toBe(true);
    expect((await session.events()).some(e => e.kind === "assistant_message")).toBe(false);
    expect(await session.reply()).toBe("");
  } finally {
    stream.destroy();
  }
});
