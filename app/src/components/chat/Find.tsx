import { useEffect, useRef, type KeyboardEvent } from "react";
import { closeFind, openFind, stepFind } from "../../ui/actions";
import { useView } from "../../ui/session";
import { Icon } from "../Icon";
import type { Matches } from "./use-matches";

export function Find({ matches }: { matches: Matches }) {
  const query = useView((v) => v.find?.query);
  return (
    <div className="find" id="find" role="search" hidden={query === undefined}>
      {query !== undefined && <FindBar query={query} matches={matches} />}
    </div>
  );
}

function FindBar({ query, matches: { current, total } }: { query: string; matches: Matches }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    stepFind(event.shiftKey ? -1 : 1);
  };

  return (
    <>
      <Icon name="search" size={15} />
      <input
        ref={input}
        id="find-input"
        placeholder="Find in chat"
        aria-label="Find in chat"
        value={query}
        onChange={({ target }) => openFind(target.value)}
        onKeyDown={onKeyDown}
      />
      <output id="find-count">{query && (total ? `${current}/${total}` : "No matches")}</output>
      <i />
      <button data-action="find-prev" aria-label="Previous match" onClick={() => stepFind(-1)}>
        <Icon name="chevronUp" size={16} />
      </button>
      <button data-action="find-next" aria-label="Next match" onClick={() => stepFind(1)}>
        <Icon name="chevronDown" size={16} />
      </button>
      <button data-action="find-close" aria-label="Close find" onClick={closeFind}>
        <Icon name="close" size={16} />
      </button>
    </>
  );
}
