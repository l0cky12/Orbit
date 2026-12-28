import { copyText } from "../../ui/actions";
import { build } from "../../ui/build";
import { openDialog } from "../../ui/overlay-state";
import { Avatar } from "../Avatar";
import { ReportActions } from "./bug-report";

export const openAbout = () =>
  openDialog({
    className: "dialog-about",
    label: "About Skydocked",
    body: (
      <>
        <Avatar bot={{ id: "about", shape: "pebble", color: "white" }} size="72px" track />
        <h2>Skydocked</h2>
        <p>{build.name}</p>
        <div className="about-actions">
          <button
            className="pill is-quiet"
            data-action="copy-version"
            onClick={() => copyText(`Skydocked ${build.name.toLowerCase()}`, "Copied version info")}
          >
            Copy version info
          </button>
          <ReportActions />
        </div>
        <p className="fine">
          {build.about}
          <br />
          Set in Inter, under the SIL Open Font License.
        </p>
      </>
    ),
  });
