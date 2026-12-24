import { createLibrary } from "../core/library/store";
import { isUnreachable, shell, troubleOf } from "../native/bridge";

/** Only the desktop app has a workspace. The browser preview shows the sample items. */
export const library = createLibrary(shell, (error) => ({ reason: troubleOf(error), isUnreachable: isUnreachable(error) }));
