export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };
export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown };
export type OpaqueBlock = { type: 'thinking' | 'redacted_thinking'; [field: string]: unknown };
export type AssistantBlock = { type: 'text'; text: string } | ToolUseBlock | OpaqueBlock;
export type UserBlock = { type: 'text'; text: string } | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean };
export type Message = { role: 'user'; content: UserBlock[] } | { role: 'assistant'; content: AssistantBlock[] };
export type Usage = { contextTokens: number; outputTokens: number };
export type StopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'unsupported';

export type ModelRequest = { system: string; tools: ToolSpec[]; messages: Message[]; allowTools: boolean };
export type ModelReply = { content: AssistantBlock[]; stopReason: StopReason; stopDetail: string; usage: Usage; model: string };

export class RequestRejected extends Error {}

export interface Provider {
  complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply>;
}

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
export const isToolUse = (block: AssistantBlock): block is ToolUseBlock => block.type === 'tool_use';
