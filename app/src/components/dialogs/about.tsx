import { copyText } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";
import { native } from "../../ui/session";
import { Avatar } from "../Avatar";

const BUILD = native ? "Desktop build, milestone 3" : "Interactive build, milestone 2";

export const openAbout = () =>
  openDialog({
    className: "dialog-about",
    label: "About Orbit",
    body: (
      <>
        <Avatar bot={{ id: "about", shape: "pebble", color: "white" }} size="72px" track />
        <h2>Orbit</h2>
        <p>{BUILD}</p>
        <button
          className="pill is-quiet"
          data-action="copy-version"
          onClick={() => copyText(`Orbit ${BUILD.toLowerCase()}`, "Copied version info")}
        >
          Copy version info
        </button>
        <p className="fine">
          {native ? "Conversations run on agentd. Files, apps, routines and computers are still examples." : "Every Bot, reply, file and app here is simulated."}
          <br />
          Set in Inter, under the SIL Open Font License.
        </p>
      </>
    ),
  });
