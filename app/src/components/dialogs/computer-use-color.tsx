import { isWindows } from "../../native/bridge";
import { useView } from "../../ui/session";
import { COMPUTER_USE_COLOR } from "../../ui/state";
import { cssVars } from "../Avatar";
import { Row, setPref, SwatchRow, type Swatch } from "./setting-rows";
import "./computer-use-color.css";

const COLORS: readonly Swatch<string>[] = [
  { label: "Red", value: "#ff3b30" },
  { label: "Orange", value: "#ff8a00" },
  { label: "Yellow", value: "#ffd60a" },
  { label: "Green", value: "#22b455" },
  { label: "Teal", value: "#12a5a5" },
  { label: "Blue", value: "#1a6df0" },
  { label: "Purple", value: COMPUTER_USE_COLOR },
  { label: "Pink", value: "#ff3d9a" },
].map((color) => ({ ...color, tone: color.value }));

const pick = (value: string) => setPref("computerUseColor", value.toLowerCase());

/** The outline of the pointer. White does not show around a very light color, so overlay.py makes the same choice. */
const outline = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b <= 0.475 ? "#fff" : "#17181c";
};

const ARROW = "M4 4 23.5 13.2 15 16.4 11.2 25z";

const Preview = ({ color }: { color: string }) => (
  <div className="computer-use-preview" aria-hidden="true" style={cssVars({ "--tone": color, "--outline": outline(color) })}>
    <svg viewBox="0 0 27 30" width="24" height="27" strokeLinejoin="round">
      <path className="is-outline" d={ARROW} strokeWidth="7" />
      <path d={ARROW} strokeWidth="2.6" />
    </svg>
    <span><i />Typing in Notes<b>{isWindows() && "Esc"}</b></span>
  </div>
);

export function ComputerUseColor() {
  const color = useView((v) => v.prefs.computerUseColor ?? COMPUTER_USE_COLOR);
  return (
    <>
      <SwatchRow label="Color" name="computerUseColor" choices={COLORS} value={color} onPick={pick} />
      <Row label="Any color" note="Choose your own shade for the border, the pointer and the pill">
        <input className="computer-use-any" type="color" aria-label="Any color" value={color} onChange={(event) => pick(event.target.value)} />
      </Row>
      <Preview color={color} />
    </>
  );
}
