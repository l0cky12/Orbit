import type { ReactNode } from "react";

interface Props {
  title: string;
  action?: ReactNode;
  viewAll?: (() => void) | undefined;
  children: ReactNode;
}

export function Group({ title, action, viewAll, children }: Props) {
  return (
    <section className="apps-group">
      <header>
        <h3>{title}</h3>
        {action}
        {viewAll && <button onClick={viewAll}>View all</button>}
      </header>
      <div className="apps-grid">{children}</div>
    </section>
  );
}
