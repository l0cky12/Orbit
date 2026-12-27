/**
 * What Orbit Cloud says when it refuses or cannot answer, in the words this app shows. Cloud sends a short `error` code and a
 * `message` of its own. The message is text from the network, so the app never shows it. It shows these fixed lines, and only
 * for codes it knows. Where to act is the Orbit Cloud page in the settings of Orbit on the computer.
 */
const CODES = {
  no_plan: 'This Orbit Cloud account has no plan yet. In Orbit on your computer, open Settings, then Orbit Cloud, and choose a plan. Then try again.',
  quota_reached: 'Your Orbit Cloud plan has no room for another box. In Orbit on your computer, open Settings, then Orbit Cloud, and delete a box or change your plan. Then try again.',
  home_starting: 'Your Orbit Cloud box is starting. This can take a few minutes. Wait a little, then try again. Nothing you typed is lost.',
} as const;

export type CloudCode = keyof typeof CODES;
export type CloudFailure = { problem: 'refused' | 'rejected'; message: string; code?: CloudCode };

const isCloudCode = (code: unknown): code is CloudCode => typeof code === 'string' && Object.hasOwn(CODES, code);

export function describeCloudFailure(status: number, code: unknown): CloudFailure {
  if (isCloudCode(code)) return { problem: 'rejected', message: CODES[code], code };
  if (status === 429) return { problem: 'rejected', message: 'Orbit Cloud asks you to slow down. Wait a minute, then try again.' };
  if (status >= 500) return { problem: 'rejected', message: `Orbit Cloud is not available right now (error ${status}). Try again in a few minutes.` };
  return { problem: 'rejected', message: `Orbit Cloud did not accept this (error ${status}).` };
}

/** The build of the app can supply the address of Orbit Cloud, so that a person who signs in is never asked for a server. */
export const BUILD_CLOUD_URL: string | undefined = process.env.EXPO_PUBLIC_ORBIT_CLOUD_URL;
