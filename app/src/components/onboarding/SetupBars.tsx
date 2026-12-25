import { useEffect } from "react";
import { QUESTIONS } from "../../core/interview";
import type { Bot } from "../../core/types";
import { lacksProvider } from "../../core/providers/readiness";
import { useIsReachable } from "../../native/desktop";
import { focusComposer } from "../../ui/actions";
import { interview, useQuestion } from "../../ui/interview";
import { providers, useChoice, useProviders } from "../../ui/models";
import { openSettings } from "../dialogs/settings";

export function useNoProvider({ selection }: Bot): boolean {
  const { overview } = useProviders();
  const choice = useChoice();
  const reachable = useIsReachable();

  useEffect(() => {
    if (!reachable) return;
    const check = () => void providers.load();
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [reachable]);

  return overview !== null && lacksProvider(overview, choice ?? selection);
}

function InterviewBar({ question }: { question: number }) {
  const skip = (act: () => void) => () => {
    act();
    focusComposer();
  };
  return (
    <div className="setup-bar" id="interview-bar" role="group" aria-label="Interview">
      <span>Question {question + 1} of {QUESTIONS.length}</span>
      <button className="link-button" data-action="skip-question" onClick={skip(interview.skipQuestion)}>Skip question</button>
      <button className="link-button" data-action="skip-interview" onClick={skip(interview.skipAll)}>Skip interview</button>
    </div>
  );
}

export const NoProvider = ({ onOpen }: { onOpen: () => void }) => (
  <div className="setup-bar" id="no-provider" role="status">
    <span>No provider set up</span>
    <button className="link-button" data-action="open-providers" onClick={onOpen}>Open Provider settings</button>
  </div>
);

interface Setup {
  noProvider: boolean;
  question: number | null;
}

export const useSetup = (bot: Bot): Setup => ({ noProvider: useNoProvider(bot), question: useQuestion(bot.id) });

export function SetupBars({ noProvider, question }: Setup) {
  return (
    <>
      {noProvider && <NoProvider onOpen={() => openSettings("providers")} />}
      {question !== null && <InterviewBar question={question} />}
    </>
  );
}
