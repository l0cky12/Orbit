import { z } from 'zod';

export const ServiceId = z.enum(['gmail', 'calendar', 'sheets', 'docs', 'sites']);
export type ServiceId = z.infer<typeof ServiceId>;

type Service = { label: string; description: string; scopes: string[] };

const FIND_FILES = 'drive.metadata.readonly';

export const SERVICES: Record<ServiceId, Service> = {
  gmail: { label: 'Gmail', description: 'Search and read mail, write drafts and send', scopes: ['gmail.readonly', 'gmail.compose'] },
  calendar: { label: 'Google Calendar', description: 'Read calendars, and add, change or delete events', scopes: ['calendar.calendarlist.readonly', 'calendar.events'] },
  sheets: { label: 'Google Sheets', description: 'Find, read, create and edit spreadsheets', scopes: ['spreadsheets', FIND_FILES] },
  docs: { label: 'Google Docs', description: 'Find, read, create and add to documents', scopes: ['documents', FIND_FILES] },
  sites: { label: 'Google Sites', description: 'List your sites and see who changed them. Google has no way to edit them from here.', scopes: [FIND_FILES] },
};

export const labelOf = (service: ServiceId) => SERVICES[service].label;
export const scopesOf = (services: ServiceId[]) => [...new Set(services.flatMap((service) => SERVICES[service].scopes))].map((scope) => `https://www.googleapis.com/auth/${scope}`);

export const serverNameOf = (service: ServiceId) => `orbit-${service}`;
export const isGoogleServer = (name: string) => ServiceId.options.some((service) => serverNameOf(service) === name);
