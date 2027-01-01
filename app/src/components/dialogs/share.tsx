import { useEffect, useRef, useState } from "react";
import { useAccountName } from "../../ui/account";
import { openDialog } from "../../ui/overlay-state";
import { currentBot } from "../../ui/session";
import { Field } from "./form";

const initialsOf = (who: string) =>
  who
    .split(/[\s@.]+/)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join("")
    .toUpperCase();

const Person = ({ name, owner }: { name: string; owner?: boolean }) => (
  <li>
    {owner ? <span className="skydocked-mark" aria-hidden="true" /> : <span className="initials">{initialsOf(name)}</span>}
    <b>{name}</b>
    <small>{owner ? "Owner" : "Can chat"}</small>
  </li>
);

function Share({ botName }: { botName: string }) {
  const owner = useAccountName();
  const [added, setAdded] = useState<readonly string[]>([]);
  const [who, setWho] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <>
      <p>{`Anyone you add can read this conversation and ask ${botName} for things.`}</p>
      <form
        className="share-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (!who.trim()) return;
          setAdded([...added, who.trim()]);
          setWho("");
        }}
      >
        <Field
          label="" name="who" placeholder="Name or email" aria-label="Name or email" ref={input}
          value={who} onChange={(event) => setWho(event.target.value)}
        />
        <button className="pill is-solid">Add</button>
      </form>
      <ul className="people">
        <Person name={owner} owner />
        {added.map((name, index) => (
          <Person key={index} name={name} />
        ))}
      </ul>
      <p className="fine">Sharing is simulated. No invitation is sent.</p>
    </>
  );
}

export function openShare() {
  const bot = currentBot();
  if (bot) openDialog({ className: "dialog-small dialog-share", title: `Share ${bot.name}`, body: <Share botName={bot.name} /> });
}
