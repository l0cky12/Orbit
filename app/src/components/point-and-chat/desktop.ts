import { selectionOf } from "../../core/providers/catalog";
import { shell } from "../../native/bridge";
import { currentChoice, hasNoProvider, needsProviders, NO_PROVIDER, providers } from "../../ui/models";
import { parseAnswer } from "./annotations";
import type { ScreenService } from "./overlay";
import { forModel, readPicture } from "./picture";

export const desktopScreen: ScreenService = {
  async capture() {
    const region = await shell.capturedRegion();
    return readPicture(await shell.capturedPicture(), region);
  },
  show: shell.showPointAndChat,
  async ask(question, picture) {
    if (needsProviders()) await providers.load();
    if (hasNoProvider()) throw new Error(NO_PROVIDER);
    const model = currentChoice();
    return parseAnswer(await shell.askAboutScreen({ question, image: forModel(picture), ...(model && { selection: selectionOf(model) }) }));
  },
  captureAgain: shell.captureAgain,
  dismiss: shell.dismissPointAndChat,
};
