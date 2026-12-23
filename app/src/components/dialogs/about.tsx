import { copyText } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";
import { Avatar } from "../Avatar";

export const openAbout = () =>
  openDialog({
    className: "dialog-about",
    label: "About Orbit",
    body: (
      <>
        <Avatar bot={{ id: "about", shape: "pebble", color: "white" }} size="72px" track />
        <h2>Orbit</h2>
        <p>Interactive build, milestone 2</p>
        <button
          className="pill is-quiet"
          data-action="copy-version"
          onClick={() => copyText("Orbit interactive build, milestone 2", "Copied version info")}
        >
          Copy version info
        </button>
        <p className="fine">
          Every Bot, reply, file and app here is simulated.
          <br />
          Set in Inter, under the SIL Open Font License.
        </p>
      </>
    ),
  });
