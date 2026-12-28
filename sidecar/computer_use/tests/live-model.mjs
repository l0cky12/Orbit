import { createInterface } from "node:readline";
import { propose } from "../../../dist/computer-use.js";
import { OpenAICompatibleProvider } from "../../../dist/openai-compat.js";

const provider = new OpenAICompatibleProvider({
  kind: "ollama", model: process.argv[2], baseURL: "http://127.0.0.1:11434/v1",
}, undefined);

for await (const line of createInterface({ input: process.stdin })) {
  const answer = await propose(provider, JSON.parse(line), AbortSignal.timeout(180000));
  console.log(JSON.stringify(answer));
}
