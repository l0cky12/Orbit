import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { closeDialog, menuOpen } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { rankSuggestions } from "./app-search";

export interface Suggestion {
  key: string;
  label: string;
  icon: ReactNode;
  hint?: string;
  open: () => void;
}

export function AppSearch({ query, setQuery, items }: {
  query: string;
  setQuery: (query: string) => void;
  items: Suggestion[];
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  const [active, setActive] = useState("");
  const options = rankSuggestions(query, items);
  const expanded = show && options.length > 0;
  const index = Math.max(0, options.findIndex(item => item.key === active));
  const choose = (item: Suggestion) => {
    setShow(false);
    item.open();
  };
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (expanded) list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [expanded, index, query]);
  return (
    <div className="app-search">
      <label>
        <Icon name="search" size={22} />
        <input ref={input} type="search" role="combobox" placeholder="Search across apps and skills" aria-label="Search apps"
          aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
          aria-activedescendant={expanded ? id + index : undefined}
          value={query} onChange={event => {
            setQuery(event.target.value);
            setActive("");
            setShow(true);
          }}
          onClick={() => setShow(true)}
          onBlur={() => setShow(false)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || menuOpen()) return;
            if (event.key === "Escape") {
              // WebKit consumes Escape even when a search field is empty.
              event.preventDefault();
              setShow(false);
              if (query) setQuery("");
              else if (!event.repeat) closeDialog();
            } else if (options.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              const next = expanded ? (index + step + options.length) % options.length : step === 1 ? 0 : options.length - 1;
              setShow(true);
              setActive(options[next]!.key);
            } else if (expanded && event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) choose(options[index]!);
            }
          }} />
      </label>
      {expanded && (
        <div ref={list} className="app-suggestions scrolls" id={id} role="listbox" aria-label="Apps and skills"
          onMouseDown={event => event.preventDefault()}>
          {options.map((item, i) => (
            <div role="option" id={id + i} key={item.key} aria-selected={i === index}
              title={[item.label, item.hint].filter(Boolean).join(" · ")}
              onMouseMove={event => { if (event.movementX || event.movementY) setActive(item.key); }} onClick={() => choose(item)}>
              {item.icon}
              <span dir="auto">{item.label}</span>
              {item.hint && <small>{item.hint}</small>}
              <Icon name="chevronRight" size={18} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
