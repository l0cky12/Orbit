import { redirectLink } from '../notifications/links';

export const redirectSystemPath = ({ path, initial }: { path: string; initial: boolean }) => redirectLink(path, initial);
