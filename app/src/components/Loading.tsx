import { Avatar, type AvatarProps } from "./Avatar";

export const Loading = ({ label, bot }: { label: string; bot?: AvatarProps["bot"] }) => (
  <div className="loading" role="status">
    {bot ? <Avatar bot={bot} size="44px" state="thinking" /> : <span className="skydocked-mark" aria-hidden="true" />}
    <span className="shimmer">{label}</span>
  </div>
);
