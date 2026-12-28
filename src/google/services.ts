import { z } from 'zod';

export const ServiceId = z.enum(['gmail', 'calendar', 'sheets', 'docs', 'sites', 'drive', 'tasks', 'slides', 'contacts']);
export type ServiceId = z.infer<typeof ServiceId>;

type Service = { label: string; description: string; scopes: string[] };

const FIND_FILES = 'drive.metadata.readonly';

export const SERVICES: Record<ServiceId, Service> = {
  gmail: { label: 'Gmail', description: 'Search and read mail, write drafts and send', scopes: ['gmail.readonly', 'gmail.compose'] },
  calendar: { label: 'Google Calendar', description: 'Read calendars, and add, change or delete events', scopes: ['calendar.calendarlist.readonly', 'calendar.events'] },
  sheets: { label: 'Google Sheets', description: 'Find, read, create and edit spreadsheets', scopes: ['spreadsheets', FIND_FILES] },
  docs: { label: 'Google Docs', description: 'Find, read, create and add to documents', scopes: ['documents', FIND_FILES] },
  sites: { label: 'Google Sites', description: 'List sites and see who changed them', scopes: [FIND_FILES] },
  drive: { label: 'Google Drive', description: 'Find files and view their metadata', scopes: [FIND_FILES] },
  tasks: { label: 'Google Tasks', description: 'View task lists, add tasks and mark them complete', scopes: ['tasks'] },
  slides: { label: 'Google Slides', description: 'Find, read and create presentations, and add text slides', scopes: ['presentations', FIND_FILES] },
  contacts: { label: 'Google Contacts', description: 'List and search contacts by name, email or phone number', scopes: ['contacts.readonly'] },
};

export const labelOf = (service: ServiceId) => SERVICES[service].label;
export const scopesOf = (services: ServiceId[]) => [...new Set(services.flatMap((service) => SERVICES[service].scopes))].map((scope) => `https://www.googleapis.com/auth/${scope}`);

export const serverNameOf = (service: ServiceId) => `orbit-${service}`;
export const isGoogleServer = (name: string) => ServiceId.options.some((service) => serverNameOf(service) === name);

/** The tools of Skydocked's built-in Google services, which name their server as `mcp__orbit-<service>__<tool>`. */
export const googleToolPrefixes = ServiceId.options.map((service) => `mcp__${serverNameOf(service)}__`);
export const isGoogleTool = (name: string) => googleToolPrefixes.some((prefix) => name.startsWith(prefix));
