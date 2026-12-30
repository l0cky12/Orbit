import type { ReactNode } from "react";
import type { IconName } from "../../lib/icon-paths";
import type { LibraryState } from "../../core/library/store";
import type { WorkspaceItem } from "../../core/library/types";
import { Icon } from "../Icon";

export const Empty = ({ title, icon = "page", children }: { title: string; icon?: IconName; children: ReactNode }) => (
  <div className="empty">
    <Icon name={icon} size={26} />
    <b>{title}</b>
    {children}
  </div>
);

interface LibraryNoticeProps extends LibraryState {
  onRetry: () => void;
  children: (items: readonly WorkspaceItem[]) => ReactNode;
}

/** The files in the workspace, or why there are none to show. */
export function LibraryNotice({ items, truncated, trouble, onRetry, children }: LibraryNoticeProps) {
  if (trouble) {
    return (
      <div role="alert">
        <Empty title={trouble.isUnreachable ? "Skydocked cannot reach agentd" : "Skydocked cannot read the workspace"}>
          <p>{trouble.isUnreachable ? "Your files show up here when agentd is running." : trouble.reason}</p>
          <button type="button" className="mini" data-action="library-retry" onClick={onRetry}>Try again</button>
        </Empty>
      </div>
    );
  }
  if (!items) return <p className="library-none" role="status">Loading files…</p>;
  if (!items.length && !truncated) {
    return (
      <Empty title="Nothing here yet">
        <p>Files that your Bots write in the workspace will show up here. All Bots share it.</p>
      </Empty>
    );
  }
  return (
    <>
      {truncated && <p className="library-none">The workspace has more files than the Library can list. Some files, even new ones, are not shown.</p>}
      {items.length > 0 && children(items)}
    </>
  );
}
