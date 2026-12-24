import { selectionOf } from "../../core/providers/catalog";
import { shell } from "../../native/bridge";
import { view } from "../../ui/session";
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
    const { model } = view.get().prefs;
    return parseAnswer(await shell.askAboutScreen({ question, image: forModel(picture), ...(model && { selection: selectionOf(model) }) }));
  },
  captureAgain: shell.captureAgain,
  dismiss: shell.dismissPointAndChat,
};
