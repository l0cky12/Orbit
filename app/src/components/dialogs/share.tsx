import { useEffect, useRef, useState } from "react";
import { account } from "../../core/sample";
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

const Person = ({ initials, name, role }: { initials: string; name: string; role: string }) => (
  <li>
    <span className="initials">{initials}</span>
    <b>{name}</b>
    <small>{role}</small>
  </li>
);

function Share({ botName }: { botName: string }) {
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
        <Person initials={account.initials} name={account.name} role="Owner" />
        {added.map((name, index) => (
          <Person key={index} initials={initialsOf(name)} name={name} role="Can chat" />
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
