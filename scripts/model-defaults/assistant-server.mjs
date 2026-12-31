// A stand-in calendar and reminder list for the model evaluation. Its state is one JSON file that the evaluation reads afterwards.
import { readFileSync, writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const file = process.argv[2];
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const change = (edit) => {
  const state = read();
  const answer = edit(state);
  writeFileSync(file, JSON.stringify(state));
  return answer;
};
const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const server = new McpServer({ name: 'assistant', version: '1.0.0' });
const time = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/).describe('Local time as YYYY-MM-DDTHH:MM');
const tool = (name, description, inputSchema, run) => server.registerTool(name, { description, inputSchema }, async (input) => {
  try {
    return text(await run(input));
  } catch (error) {
    return { ...text({ error: error.message }), isError: true };
  }
});
const eventIn = (state, id) => {
  const event = state.events.find((each) => each.id === id);
  if (!event) throw new Error(`there is no event ${id}`);
  return event;
};

tool('list_events', 'Lists calendar events that start in a range of days.', { from: z.iso.date(), to: z.iso.date() }, ({ from, to }) =>
  read().events.filter(({ start }) => start.slice(0, 10) >= from && start.slice(0, 10) <= to).toSorted((a, b) => a.start.localeCompare(b.start)));
tool('create_event', 'Adds an event to the calendar.', { title: z.string(), start: time, end: time, guests: z.array(z.string()).default([]) }, (event) =>
  change((state) => {
    const added = { id: `new-${state.events.length + 1}`, ...event };
    state.events.push(added);
    return added;
  }));
tool('update_event', 'Changes the title, the time or the guests of an event.', { id: z.string(), title: z.string().optional(), start: time.optional(), end: time.optional(), guests: z.array(z.string()).optional() }, ({ id, ...next }) =>
  change((state) => Object.assign(eventIn(state, id), next)));
tool('delete_event', 'Deletes an event.', { id: z.string() }, ({ id }) =>
  change((state) => {
    eventIn(state, id);
    state.events = state.events.filter((each) => each.id !== id);
    return { deleted: id };
  }));
tool('list_reminders', 'Lists the reminders.', {}, () => read().reminders);
tool('create_reminder', 'Adds a reminder.', { text: z.string(), at: time }, (reminder) =>
  change((state) => {
    const added = { id: `r-new-${state.reminders.length + 1}`, ...reminder };
    state.reminders.push(added);
    return added;
  }));
tool('delete_reminder', 'Deletes a reminder.', { id: z.string() }, ({ id }) =>
  change((state) => {
    if (!state.reminders.some((each) => each.id === id)) throw new Error(`there is no reminder ${id}`);
    state.reminders = state.reminders.filter((each) => each.id !== id);
    return { deleted: id };
  }));

await server.connect(new StdioServerTransport());
