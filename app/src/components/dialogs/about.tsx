import { copyText } from "../../ui/actions";
import { build } from "../../ui/build";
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
        <p>{build.name}</p>
        <button
          className="pill is-quiet"
          data-action="copy-version"
          onClick={() => copyText(`Orbit ${build.name.toLowerCase()}`, "Copied version info")}
        >
          Copy version info
        </button>
        <p className="fine">
          {build.about}
          <br />
          Set in Inter, under the SIL Open Font License.
        </p>
      </>
    ),
  });
