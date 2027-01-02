import { z } from 'zod';
import { DaemonError, type DaemonClient } from '../api/client';

export const COLORS = ['blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'purple', 'brown', 'grey', 'white'] as const;
export type Color = (typeof COLORS)[number];
export type NewBot = { id: string; name: string; about: string; instructions: string; color: Color };

/** Home replaces the whole list, and deletes a Bot that is not in it. So each Bot goes back with all its fields, also those this app does not know. */
const Profile = z.object({
  revision: z.number().int().nonnegative(),
  bots: z.array(z.looseObject({ id: z.string(), name: z.string() })),
  byBot: z.record(z.string(), z.string()),
});
const PATH = '/v1/home/profile';
const MAX_BOTS = 200;
const MAX_TRIES = 3;

const refuse = (message: string) => new DaemonError('rejected', message);
const plain = (name: string) => name.trim().toLowerCase();

/** What Home gives to a Bot that another Bot makes. */
const botOf = ({ id, name, about, instructions, color }: NewBot) => ({
  id,
  name: name.trim(),
  instructions: instructions.trim(),
  selection: null,
  profile: {
    about: about.trim(), instructions: instructions.trim(), shape: 'pebble', color, language: 'Auto-detect', voice: { name: '', speed: 1 },
    tasks: [], suggestions: [{ icon: 'clock', label: 'Create a routine' }],
  },
});

/** Adds a Bot and returns the id of its chat. A second call with the same `id` finds the Bot that the first one made, so a lost answer cannot make two. */
export async function createBot(client: Pick<DaemonClient, 'request'>, bot: NewBot): Promise<string> {
  for (let tries = 1; ; tries++) {
    const { revision, bots, byBot } = await client.request(PATH, Profile);
    const made = byBot[bot.id];
    if (made) return made;
    if (bots.some(({ name }) => plain(name) === plain(bot.name))) throw refuse(`You already have a Bot named ${bot.name.trim()}. Choose another name.`);
    if (bots.length >= MAX_BOTS) throw refuse(`You have ${MAX_BOTS} Bots, which is the most that Skydocked keeps.`);
    try {
      const saved = await client.request(PATH, Profile, { method: 'PUT', body: { revision, bots: [...bots, botOf(bot)] } });
      const chat = saved.byBot[bot.id];
      if (!chat) throw refuse('Skydocked did not keep the new Bot. Try again.');
      return chat;
    } catch (error) {
      // Another device changed the list after this phone read it.
      if (!(error instanceof DaemonError && error.status === 409)) throw error;
      if (tries === MAX_TRIES) throw refuse('Your Bots are changing on another device. Wait a moment, then try again.');
    }
  }
}
