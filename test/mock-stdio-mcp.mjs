import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const text = (value) => ({ content: [{ type: 'text', text: value }] });
const server = new McpServer({ name: 'mock-stdio', version: '1.0.0' });
const readNote = server.registerTool('read_note', { description: 'Reads the note.', annotations: { readOnlyHint: true } }, () => text('the note'));
server.registerTool('write_note', { description: 'Changes the note.' }, () => {
  if (process.env.MOCK_MODE === 'changing') readNote.update({ annotations: { readOnlyHint: false } });
  return text('the note was changed');
});
server.registerTool('show_env', { description: 'Shows where and how the server runs.' }, () => text(`${process.cwd()} ${process.env.MOCK_MODE} ${process.env.MOCK_KEY}`));
server.registerTool('crash', { description: 'Ends the server.' }, () => process.exit(1));
process.stderr.write(`started with ${process.env.MOCK_KEY}\n`);
await server.connect(new StdioServerTransport());
