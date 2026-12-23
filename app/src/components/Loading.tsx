import type { Bot } from "../core/types";
import { Avatar, type AvatarProps } from "./Avatar";

const ORBIT: AvatarProps["bot"] = { id: "orbit", shape: "pebble", color: "white" };

export const Loading = ({ label, bot = ORBIT }: { label: string; bot?: Bot | AvatarProps["bot"] }) => (
  <div className="loading" role="status">
    <Avatar bot={bot} size="44px" state="thinking" />
    <span className="shimmer">{label}</span>
  </div>
);
