import { z } from 'zod';

const flag = z.boolean().optional().catch(undefined);
/** The desktop app adds shapes and colours over time, so an unknown one still draws a Bot. */
const Look = z.object({ photo: z.string().startsWith('data:image/').optional().catch(undefined), shape: z.string().catch('pebble'), color: z.string().catch(''), pinned: flag, hidden: flag });
export type Look = z.infer<typeof Look>;

const Profile = z.object({ id: z.string(), profile: Look.nullable().catch(null) });
export const HomeProfile = z.object({ bots: z.array(Profile) });
export type Looks = ReadonlyMap<string, Look>;
