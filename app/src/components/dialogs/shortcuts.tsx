import { Fragment, useEffect, useRef } from "react";
import { openDialog } from "../../ui/overlay-state";
import { shortcuts, type Shortcut } from "../../ui/shortcuts";
import { Caps } from "./Caps";

const KeyRow = ({ label, hint, binds, joiner }: Shortcut) => (
  <div>
    <span>{label}</span>
    {hint && (
      <small>
        <Caps keys={hint[0]} />
        {hint[1]}
      </small>
    )}
    <span className="key-binds">
      {binds.map(([keys], index) => (
        <Fragment key={keys}>
          {index > 0 && joiner}
          <Caps keys={keys.split(" ")} />
        </Fragment>
      ))}
    </span>
  </div>
);

const KeyColumn = ({ groups }: { groups: typeof shortcuts }) => (
  <div>
    {groups.map(({ title, rows }) => (
      <section key={title}>
        <h3>{title}</h3>
        {rows.map((row) => (
          <KeyRow key={row.label} {...row} />
        ))}
      </section>
    ))}
  </div>
);

function Shortcuts() {
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => grid.current?.focus(), []);
  return (
    <div className="keys-grid scrolls" tabIndex={0} ref={grid}>
      <KeyColumn groups={shortcuts.slice(0, 2)} />
      <KeyColumn groups={shortcuts.slice(2)} />
    </div>
  );
}

export const openShortcuts = () => openDialog({ className: "dialog-wide dialog-keys", title: "Keyboard shortcuts", body: <Shortcuts /> });
