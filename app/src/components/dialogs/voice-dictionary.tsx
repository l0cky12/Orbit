import { useEffect, useState, type FormEvent } from "react";
import { readWords, withWords } from "../../core/voice/dictionary";
import { troubleOf } from "../../native/bridge";
import { useView, view } from "../../ui/session";
import { sharedWords, useSharedWords } from "../../ui/shared-words";
import { Icon } from "../Icon";
import { textIn } from "./form";
import { Section, setPref } from "./setting-rows";
import "./voice-extras.css";

interface WordListProps {
  title: string;
  note: string;
  name: string;
  words: readonly string[];
  trouble?: string | null;
  onAdd: (words: readonly string[]) => void | Promise<void>;
  onRemove: (word: string) => void | Promise<void>;
}

function WordList({ title, note, name, words, trouble: loadTrouble, onAdd, onRemove }: WordListProps) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const trouble = refused ?? loadTrouble;
  const change = async (act: () => void | Promise<void>) => {
    setBusy(true);
    setRefused(null);
    try {
      await act();
    } catch (error) {
      setRefused(troubleOf(error));
    }
    setBusy(false);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = textIn(new FormData(form), "words");
    void change(async () => {
      const added = readWords(typed);
      if (added.length === 0) return;
      await onAdd(added);
      form.reset();
    });
  };
  return (
    <Section title={title}>
      <form className="words-add" data-words={name} onSubmit={onSubmit}>
        <label className="field">
          <span>{note}</span>
          <input name="words" autoComplete="off" spellCheck={false} placeholder="Names and terms, separated by commas" aria-label={title} />
        </label>
        <button className="pill" disabled={busy}>
          <Icon name="plus" size={13} />
          Add
        </button>
      </form>
      {words.length > 0 && (
        <ul className="words" aria-label={title}>
          {words.map((word) => (
            <li key={word}>
              {word}
              <button type="button" data-action="remove-word" aria-label={`Remove ${word}`} disabled={busy} onClick={() => void change(() => onRemove(word))}>
                <Icon name="close" size={10} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {trouble && <p className="voice-heard is-trouble" role="alert">{trouble}</p>}
    </Section>
  );
}

const NONE: readonly string[] = [];
const personalWords = () => view.get().prefs.dictionary ?? NONE;

export function Dictionaries() {
  const personal = useView((v) => v.prefs.dictionary ?? NONE);
  const shared = useSharedWords();
  useEffect(() => void sharedWords.load(), []);
  return (
    <>
      <WordList
        title="Your dictionary" name="personal" words={personal}
        note="Dictation writes these words exactly as you spell them here. They stay on this device."
        onAdd={(words) => setPref("dictionary", withWords(personalWords(), words))}
        onRemove={(word) => setPref("dictionary", personalWords().filter((each) => each !== word))}
      />
      <WordList
        title="Shared dictionary" name="shared" words={shared.words} trouble={shared.trouble}
        note="Saved with this workspace, so every Skydocked app that connects to it uses these words. Your own spelling goes first."
        onAdd={sharedWords.add} onRemove={sharedWords.remove}
      />
    </>
  );
}
