import { copyText } from "../../ui/actions";
import { build } from "../../ui/build";
import { openDialog } from "../../ui/overlay-state";
import { ReportActions } from "./bug-report";

export const openAbout = () =>
  openDialog({
    className: "dialog-about",
    label: "About Skydocked",
    body: (
      <>
        <h2 className="skydocked-signature" aria-label="Skydocked" />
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
